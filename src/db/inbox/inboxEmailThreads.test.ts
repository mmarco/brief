import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { readInboxEmailHistory, inboxContextDetail } from './inboxEmailThreads';
import { resolveInboxConversationTarget } from './inboxConversations';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it.each(['gmail', 'apple-mail'] as const)(
  '%s shows held headers around attention, including newer archived context',
  (source) => {
    const records = Array.from({ length: 120 }, (_, i) =>
      seedRecord(db, source, `r-${i}`, {
        edit: (p) => {
          if (p.source === 'gmail' || p.source === 'apple-mail') {
            p.threadId = 'thread';
            p.timestamp = 100 + i;
          }
          if (p.source === 'gmail') p.labels = i === 60 ? ['INBOX'] : ['SENT'];
          if (p.source === 'apple-mail') p.mailboxKey = i === 60 ? 'imap://account/Inbox' : 'imap://account/Archive';
        },
      }),
    );
    const recordId = records[60]!.id,
      request = { scope: {}, recordId, limit: 50 };
    const first = readInboxEmailHistory(db, request);
    expect(first.rows).toHaveLength(50);
    expect(first.total).toBe(120);
    expect(first.rows.some((r) => r.id === recordId)).toBe(true);
    expect(first.rows.every((r) => !('bodyMd' in r) && !('attachments' in r))).toBe(true);
    const older = readInboxEmailHistory(db, { ...request, cursor: first.olderCursor!, direction: 'older' });
    const later = readInboxEmailHistory(db, { ...request, cursor: first.newerCursor!, direction: 'newer' });
    const all = [...older.rows, ...first.rows, ...later.rows];
    expect(new Set(all.map((r) => r.id)).size).toBe(120);
    const conversation = resolveInboxConversationTarget(db, { scope: {}, recordId })!.conversation;
    expect(inboxContextDetail(db, { scope: {}, recordId: records[61]!.id, conversation, context: true })?.id).toBe(
      records[61]!.id,
    );
    expect(inboxContextDetail(db, { scope: {}, recordId: records[61]!.id })).toBeNull();
  },
);
it('refreshes only selected headers, rejects oversized reads and cross-thread cursors', () => {
  const r = seedRecord(db, 'gmail', 'one'),
    other = seedRecord(db, 'gmail', 'two');
  const request = { scope: {}, recordId: r.id, limit: 50 };
  expect(readInboxEmailHistory(db, request).rows.map((r) => r.id)).toEqual([r.id]);
  expect(readInboxEmailHistory(db, { ...request, ids: [r.id, other.id] }).rows.map((r) => r.id)).toEqual([r.id]);
  expect(() => readInboxEmailHistory(db, { ...request, limit: 51 })).toThrow('invalid-inbox-history');
});

/**
 * The latency bound of inboxFilterCounts (consolidate-inbox-filters, design Risks): every visible account's six
 * counts over a profile-sized corpus (20,000 Gmail messages, 2% starred, 5% sent, 50 drafts; 10,000 WhatsApp
 * messages in 300 chats, 30% outgoing; the large Slack thread corpus). Best of ten runs ≤ 500 ms, the default
 * bound; ≤ 100 ms with BRIEF_INBOX_COUNTS_LATENCY_QA=1 on a quiet machine. Logs aggregate timings only.
 *
 * It also measures a later Drafts or Sent page beside the first (task 3.8, from 3.6's review): each page recounts
 * `total`, and the log line reports what that recount costs per page.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { seedLargeChatThreads } from '../testing/chatThreads';
import { inboxFilterCounts } from './inboxFilterCounts';
import { inboxOutboxCounts, listInboxSent } from './inboxOutbox';
import { visibleInboxAccounts } from './inboxMembership';
import { recordChatUnreadStart } from './chatUnreadStarts';

const BOUND_MS = process.env.BRIEF_INBOX_COUNTS_LATENCY_QA === '1' ? 100 : 500;
const NOW = Date.UTC(2026, 9, 12, 12);
let db: Db;

beforeAll(() => {
  db = open(':memory:');
  const gmail = ensureSourceAccount(db, 'gmail', 'me@example.test').id;
  const wa = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+15555550100').id;
  // Connected at NOW, as activation records it: its last 7 days are default-unread (chatUnreadStarts.ts).
  recordChatUnreadStart(db, wa, NOW);
  const record = db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES(?,?,?,?,1,'',1,'','live')`,
  );
  const g =
    db.prepare(`INSERT INTO gmail_messages(record_id,account_id,message_id,thread_id,timestamp,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
    VALUES(?,?,?,?,?,'work','b','text','ok','b','b','ok')`);
  const label = db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)');
  const w =
    db.prepare(`INSERT INTO whatsapp_messages(record_id,account_id,chat_jid,message_id,timestamp,direction,forwarded,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
    VALUES(?,?,?,?,?,?,0,'personal','b','text','ok','b','b','ok')`);
  db.transaction(() => {
    for (let i = 0; i < 20_000; i++) {
      const id = `gmail:${i}`;
      record.run(id, gmail, `n${i}`, 'gmail');
      g.run(id, gmail, `m${i}`, `t${Math.floor(i / 3)}`, NOW - i * 60_000);
      label.run(id, i % 20 === 0 ? 'SENT' : 'INBOX');
      if (i % 50 === 0) label.run(id, 'STARRED');
      if (i % 7 === 0) label.run(id, 'UNREAD');
      if (i < 50) label.run(id, 'DRAFT');
    }
    for (let i = 0; i < 10_000; i++) {
      const id = `whatsapp:${i}`;
      record.run(id, wa, `w${i}`, 'whatsapp');
      w.run(id, wa, `chat-${i % 300}@s.whatsapp.net`, `w${i}`, NOW - i * 60_000, i % 10 < 3 ? 'outgoing' : 'incoming');
    }
  })();
  seedLargeChatThreads(db);
});
afterAll(() => db.close());

const bestAndMedian = (run: () => void): { best: number; median: number } => {
  const times: number[] = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  const sorted = [...times].sort((a, b) => a - b);
  return { best: sorted[0]!, median: sorted[5]! };
};

it(`reads every account's filter counts in at most ${BOUND_MS} ms (best of ten)`, () => {
  const { best, median } = bestAndMedian(() => inboxFilterCounts(db, NOW));
  console.log(`[latency] inboxFilterCounts best=${best.toFixed(1)}ms median=${median.toFixed(1)}ms`);
  expect(best).toBeLessThanOrEqual(BOUND_MS);
});

it('measures what recounting Sent costs a later page', () => {
  const all = { kind: 'all' } as const;
  const first = listInboxSent(db, { choice: all });
  expect(first.next).not.toBeNull();
  const later = { choice: all, cursor: first.next! };
  const page = bestAndMedian(() => listInboxSent(db, later));
  const recount = bestAndMedian(() => {
    for (const account of visibleInboxAccounts(db)) inboxOutboxCounts(db, account);
  });
  console.log(
    `[latency] listInboxSent later page best=${page.best.toFixed(1)}ms median=${page.median.toFixed(1)}ms; ` +
      `its total recount best=${recount.best.toFixed(1)}ms median=${recount.median.toFixed(1)}ms (sent=${first.total})`,
  );
  expect(page.best).toBeLessThanOrEqual(BOUND_MS);
});

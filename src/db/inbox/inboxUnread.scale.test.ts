/**
 * Unread coverage and latency for individually verified WhatsApp messages. The account
 * connected 90 days ago with 20,000 incoming messages over those 90 days in 300 chats, 98% opened in Brief (a read
 * choice) and 2% unread. The counts and the first Unread page must be exact, and, under BRIEF_LATENCY=1 (wall-clock
 * bounds fail under full-suite load; vitest.config.ts), stay under the existing 500 ms default (best of ten). Logs
 * aggregate timings only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { recordChatUnreadStart } from './chatUnreadStarts';
import { inboxAccountCounts } from './inboxMembership';
import { inboxFilterCounts } from './inboxFilterCounts';
import { listInboxConversations } from './inboxConversations';

const BOUND_MS = 500;
const NOW = Date.UTC(2026, 9, 19, 12);
const DAY = 86_400_000;
const MESSAGES = 20_000;
let UNREAD = 0;
let db: Db;
let account: string;

beforeAll(() => {
  db = open(':memory:');
  account = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+15555550100').id;
  // Connected 90 days ago: its start is 97 days back, before every message.
  recordChatUnreadStart(db, account, NOW - 90 * DAY);
  const record = db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES(?,?,?,?,1,'',1,'','live')`,
  );
  const message =
    db.prepare(`INSERT INTO whatsapp_messages(record_id,account_id,chat_jid,message_id,timestamp,direction,forwarded,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
    VALUES(?,?,?,?,?,'incoming',0,'personal','b','text','ok','b','b','ok')`);
  const opened = db.prepare('INSERT INTO record_read_state(record_id,read,updated_at,choice_revision) VALUES(?,1,?,1)');
  const verified = db.prepare('INSERT INTO chat_read_observations VALUES(?,?,0,?)');
  const step = Math.floor((90 * DAY) / MESSAGES);
  db.transaction(() => {
    for (let i = 0; i < MESSAGES; i++) {
      const id = `whatsapp:${i}`;
      record.run(id, account, `w${i}`, 'whatsapp');
      message.run(id, account, `chat-${i % 300}@s.whatsapp.net`, `w${i}`, NOW - i * step);
      if (i % 50 !== 7) opened.run(id, NOW);
      else {
        verified.run(id, account, NOW);
        if (NOW - i * step >= new Date(2026, 8, 20).getTime()) UNREAD++;
      }
    }
  })();
});
afterAll(() => db.close());

const best = (run: () => void): { best: number; median: number } => {
  const times: number[] = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    run();
    times.push(performance.now() - start);
  }
  const sorted = [...times].sort((a, b) => a - b);
  return { best: sorted[0]!, median: sorted[5]! };
};
const latency = process.env.BRIEF_LATENCY === '1';

it(`Unread counts over 20,000 incoming WhatsApp messages in 90 days stay under the existing ${BOUND_MS} ms latency default`, () => {
  const counts = () => inboxAccountCounts(db, { unread: true }, NOW).find((c) => c.accountId === account)?.count;
  const filters = () => inboxFilterCounts(db, NOW).find((c) => c.accountId === account);
  const page = () => listInboxConversations(db, { source: 'whatsapp', unread: true, limit: 25 }, NOW);
  // Exact first: only verified unread messages in the active window.
  expect(counts()).toBe(UNREAD);
  expect(filters()).toMatchObject({ all: MESSAGES, unread: UNREAD });
  expect(page().messageCount).toBe(UNREAD);
  if (!latency) return;
  for (const [name, run] of [
    ['inboxAccountCounts unread', counts],
    ['inboxFilterCounts', filters],
    ['Inbox Unread page 1', page],
  ] as const) {
    const t = best(run);
    console.log(`[latency] ${name} best=${t.best.toFixed(1)}ms median=${t.median.toFixed(1)}ms`);
    expect(t.best, name).toBeLessThanOrEqual(BOUND_MS);
  }
});

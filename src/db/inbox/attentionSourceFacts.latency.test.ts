/**
 * A profile-sized, local-only read of Prioritized counts. The measured operation
 * includes account selection, sender policy resolution, and both source counts.
 * The corpus is disposable and contains no source bodies or real profile data.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { setDefaultLevels } from '../contacts/contactGroups';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { inboxAttentionCounts } from './inboxAttention';

const NOW = Date.UTC(2026, 9, 12, 12);
const GMAIL_COUNT = 20_000;
const WHATSAPP_COUNT = 10_000;
let db: Db;

beforeAll(() => {
  db = open(':memory:');
  const gmail = ensureSourceAccount(db, 'gmail', 'me@example.test').id;
  const whatsapp = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+15555550100').id;
  setDefaultLevels(db, { unknown: 'usual' }, NOW);
  const record = db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
     VALUES(?,?,?,?,1,'',1,'','live')`,
  );
  const mail = db.prepare(
    `INSERT INTO gmail_messages(record_id,account_id,message_id,thread_id,timestamp,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
     VALUES(?,?,?,?,?,'work','','text','ok','','','ok')`,
  );
  const mailLabel = db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)');
  const message = db.prepare(
    `INSERT INTO whatsapp_messages(record_id,account_id,chat_jid,message_id,timestamp,direction,forwarded,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
     VALUES(?,?,?,?,?,?,0,'personal','','text','ok','','','ok')`,
  );
  db.transaction(() => {
    for (let i = 0; i < GMAIL_COUNT; i++) {
      const id = `gmail:${i}`;
      record.run(id, gmail, `m${i}`, 'gmail');
      mail.run(id, gmail, `m${i}`, `t${Math.floor(i / 3)}`, NOW - i * 60_000);
      mailLabel.run(id, 'INBOX');
      if (i % 50 === 0) mailLabel.run(id, 'STARRED');
    }
    for (let i = 0; i < WHATSAPP_COUNT; i++) {
      const id = `whatsapp:${i}`;
      record.run(id, whatsapp, `w${i}`, 'whatsapp');
      message.run(
        id,
        whatsapp,
        `chat-${i % 300}@s.whatsapp.net`,
        `w${i}`,
        NOW - i * 60_000,
        i % 10 < 3 ? 'outgoing' : 'incoming',
      );
    }
  })();
});

afterAll(() => db.close());

it('reads Prioritized counts for a 30,000-message profile in under one second median', () => {
  const durations: number[] = [];
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    const rows = inboxAttentionCounts(db, {}, NOW);
    durations.push(performance.now() - start);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => Number.isInteger(row.count) && row.count >= 0)).toBe(true);
    expect(rows[0]!.generation).toBe(rows[1]!.generation);
  }
  const sorted = durations.slice(1).sort((a, b) => a - b);
  const median = (sorted[2]! + sorted[3]!) / 2;
  console.log(`[latency] inboxAttentionCounts records=${GMAIL_COUNT + WHATSAPP_COUNT} median=${median.toFixed(1)}ms`);
  expect(median).toBeLessThan(1_000);
});

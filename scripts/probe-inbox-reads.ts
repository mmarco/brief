/** Owned in-memory corpus only: query plans and aggregate Inbox read timings. */
import { performance } from 'node:perf_hooks';
import { open } from '../src/db/index';
import { ensureSourceAccount } from '../src/db/source/sourceAccounts';
import { inboxAccountCounts, INBOX_WHERE } from '../src/db/inbox/inboxMembership';
import { listInboxSource } from '../src/db/source/sourceInspection';
import { MIN_TIMESTAMP } from '../src/db/source/inspectionHelpers';

const db = open(':memory:');
try {
  const gmail = ensureSourceAccount(db, 'gmail', 'probe@example.test');
  const mail = ensureSourceAccount(db, 'apple-mail', 'probe-mail');
  const record =
    db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES(?,?,?,?,1,'',1,'','live')`);
  const gmailMessage =
    db.prepare(`INSERT INTO gmail_messages(record_id,account_id,message_id,timestamp,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
    VALUES(?,?,?,?,'personal','','text','source-empty','','','source-empty')`);
  const label = db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)');
  const mailMessage =
    db.prepare(`INSERT INTO apple_mail_messages(record_id,account_id,message_id,timestamp,context,body,body_format,body_status,
    normalized_body,normalized_preview,normalized_status,mailbox_key,store_key,flags,read,flagged,attachment_coverage)
    VALUES(?,?,?,?,'personal','','text','source-empty','','','source-empty',?,'probe',0,0,0,'complete')`);
  const size = 10_000;
  db.transaction(() => {
    for (let i = 0; i < size; i++) {
      const g = `gmail:probe-${i}`,
        a = `apple-mail:probe-${i}`,
        timestamp = size - i;
      record.run(g, gmail.id, `probe-${i}`, 'gmail');
      gmailMessage.run(g, gmail.id, `probe-${i}`, timestamp);
      label.run(g, i % 10 === 0 ? 'INBOX' : 'Project');
      record.run(a, mail.id, `probe-${i}`, 'apple-mail');
      mailMessage.run(
        a,
        mail.id,
        `probe-${i}`,
        timestamp,
        i % 10 === 0 ? 'imap://ACCOUNT/INBOX' : 'imap://ACCOUNT/Projects',
      );
    }
  }).immediate();

  const plans = [
    {
      source: 'gmail',
      sql: `SELECT m.record_id FROM gmail_messages m WHERE m.account_id=? AND ${INBOX_WHERE.gmail} ORDER BY coalesce(m.timestamp,${MIN_TIMESTAMP}) DESC,m.record_id DESC LIMIT 51`,
      account: gmail.id,
    },
    {
      source: 'apple-mail',
      sql: `SELECT m.record_id FROM apple_mail_messages m WHERE m.account_id=? AND ${INBOX_WHERE['apple-mail']} ORDER BY coalesce(m.timestamp,${MIN_TIMESTAMP}) DESC,m.record_id DESC LIMIT 51`,
      account: mail.id,
    },
  ];
  for (const { source, sql, account } of plans) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(account) as Array<{ detail: string }>;
    console.log(`${source} plan: ${plan.map((row) => row.detail).join(' | ')}`);
  }
  const time = (read: () => unknown): number => {
    const samples: number[] = [];
    for (let i = 0; i < 11; i++) {
      const start = performance.now();
      read();
      if (i) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    return samples[5]!;
  };
  console.log(`Corpus: ${size} Gmail and ${size} Apple Mail rows, 10% Inbox each`);
  console.log(`Counts: ${JSON.stringify(inboxAccountCounts(db))}`);
  console.log(
    `Median of 10 warm reads (ms): counts=${time(() => inboxAccountCounts(db)).toFixed(2)}, gmail-page=${time(() => listInboxSource(db, { source: 'gmail', accountId: gmail.id, limit: 50 })).toFixed(2)}, apple-mail-page=${time(() => listInboxSource(db, { source: 'apple-mail', accountId: mail.id, limit: 50 })).toFixed(2)}`,
  );
} finally {
  db.close();
}

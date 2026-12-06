/**
 * The latency bound of the two new Ask reads on main (broaden-ask-tools,
 * design D3): a corpus the size of the owner's profile (27,000 Gmail records
 * in threads of three, 14,000 WhatsApp messages in 500 chats, 2,000 notes),
 * one or two parties per record and 3,000 Contacts. The heaviest case,
 * `count_records` by Contact over every mail record, and an unfiltered
 * `list_threads` page must each take at most 150 ms at best of ten runs. The
 * best run is the guard, as in contacts.latency.test.ts: under a parallel
 * `npm test` contention alone lifts the tail, while a regression lifts the
 * floor. Logs aggregate timings only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { open, type Db } from './index';
import { ensureSourceAccount } from './source/sourceAccounts';
import { countRecords } from './recordCounts';
import { listThreads } from './threadListing';
import { threadKeyOf } from './threads';

const MAIL = 27_000,
  CHAT_MESSAGES = 14_000,
  CHATS = 500,
  NOTES = 2_000,
  CONTACTS = 3_000;
const BEST_BOUND_MS = 150;
const RUNS = 10;
const NOW = Date.UTC(2026, 9, 2, 12);

let db: Db;
beforeAll(() => {
  db = open(':memory:');
  const accounts = {
    gmail: ensureSourceAccount(db, 'gmail', 'me@example.test').id,
    whatsapp: ensureSourceAccount(db, 'whatsapp', 'whatsapp:+15555550100').id,
    'apple-notes': ensureSourceAccount(db, 'apple-notes', 'notes').id,
  };
  const record =
    db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES(?,?,?,?,1,'',1,'','live')`);
  const doc =
    db.prepare(`INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at,all_day,thread_key,thread_name)
    VALUES(?,?,?,1,?,'h',?,'work','ok',0,0,?,?)`);
  const party =
    db.prepare(`INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_timestamp,source_context,
    self,resource,source_revision,connection_generation,display_name,identity_kind,identity_value) VALUES(?,?,?,'email',?,?,?,'work',0,0,1,0,?,'email',?)`);
  const contact = db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)');
  const identity =
    db.prepare(`INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,entity_kind,entity_reason,first_seen_at,updated_at)
    VALUES('email',?,?,?,'record','person','person',1,1)`);
  const email = (i: number) => `person${i % CONTACTS}@example.test`;
  db.transaction(() => {
    for (let i = 0; i < CONTACTS; i++) {
      contact.run(`c${i}`, `Person ${i}`);
      identity.run(email(i), `c${i}`, `Person ${i}`);
    }
    let n = 0;
    const add = (
      source: 'gmail' | 'whatsapp' | 'apple-notes',
      title: string,
      thread: string | null,
      threadName: string | null,
      parties: number[],
    ) => {
      const id = `${source}:r${n}`,
        ts = NOW - n * 60_000;
      record.run(id, accounts[source], `r${n}`, source);
      doc.run(id, accounts[source], source, title, ts, thread, threadName);
      parties.forEach((p, ordinal) =>
        party.run(id, ordinal, ordinal === 0 ? 'sender' : 'to', email(p), email(p), ts, `Person ${p}`, email(p)),
      );
      n++;
    };
    for (let i = 0; i < MAIL; i++)
      add(
        'gmail',
        `Subject ${Math.floor(i / 3)}`,
        threadKeyOf(accounts.gmail, 'gmail', `t${Math.floor(i / 3)}`),
        null,
        i % 2 ? [i, i + 7] : [i],
      );
    for (let i = 0; i < CHAT_MESSAGES; i++)
      add('whatsapp', '', threadKeyOf(accounts.whatsapp, 'whatsapp', `chat${i % CHATS}`), `Chat ${i % CHATS}`, [
        i % CHATS,
      ]);
    for (let i = 0; i < NOTES; i++) add('apple-notes', `Note ${i}`, null, null, []);
  })();
  db.exec('ANALYZE');
});
afterAll(() => db.close());

function timings(run: () => unknown): { best: number; p50: number; p95: number } {
  run();
  const samples: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    run();
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  return {
    best: samples[0]!,
    p50: samples[Math.floor(RUNS * 0.5)]!,
    p95: samples[Math.min(RUNS - 1, Math.floor(RUNS * 0.95))]!,
  };
}

it(`counts every mail record by counterpart Contact within ${BEST_BOUND_MS} ms at best`, () => {
  const out = countRecords(db, { sources: ['gmail'] }, 'contact', 20, 'America/New_York');
  expect(out.total).toBe(MAIL);
  expect(out.groups).toHaveLength(20);
  const timing = timings(() => countRecords(db, { sources: ['gmail'] }, 'contact', 20, 'America/New_York'));
  console.log('count-records-contact-latency', { records: MAIL, contacts: CONTACTS, ...timing });
  expect(timing.best).toBeLessThanOrEqual(BEST_BOUND_MS);
});

it(`counts every record by month within ${BEST_BOUND_MS} ms at best`, () => {
  const timing = timings(() => countRecords(db, {}, 'month', 20, 'America/New_York'));
  console.log('count-records-month-latency', { records: MAIL + CHAT_MESSAGES + NOTES, ...timing });
  expect(timing.best).toBeLessThanOrEqual(BEST_BOUND_MS);
});

it(`lists the first page of every thread within ${BEST_BOUND_MS} ms at best`, () => {
  const page = listThreads(db, { scope: {}, limit: 20, region: 'US', now: NOW });
  expect(page.threads).toHaveLength(20);
  const timing = timings(() => listThreads(db, { scope: {}, limit: 20, region: 'US', now: NOW }));
  console.log('list-threads-latency', { threads: MAIL / 3 + CHATS, ...timing });
  expect(timing.best).toBeLessThanOrEqual(BEST_BOUND_MS);
});

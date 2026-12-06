/**
 * The first People page's latency bound (speed-up-contact-kind-rule, design
 * D3): 2,000 Contacts, half with a card, a few hundred sender-only bulk
 * senders and 300,000 eligible participant rows skewed so a few Contacts hold
 * thousands. The page carries the people/services counts, which work out the
 * listing kind (`contactKindSql`) for every Contact; the best of ten runs at
 * most 150 ms. The best run is the guard, not p95: under a full parallel
 * `npm test` the tail reached 184 ms from contention alone, while a regression
 * raises the floor. The rule as it was before this change (the bulk count
 * first, over every record) took about a second on the owner's profile and
 * 450 ms here at best, against 60 ms for the current rule (2026-10-02). Logs aggregate
 * timings only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { listContactsPage } from './contacts';
import { BULK_MIN_RECORDS } from './contactEntityKind';

const CONTACTS = 2_000;
const PARTICIPANT_ROWS = 300_000;
/** Card holders with thousands of records each: the card test settles them without a count. */
const HEAVY_PEOPLE = 5,
  HEAVY_PEOPLE_ROWS = 5_000;
/** Sender-only Contacts without a card: the only ones the bulk count reaches. */
const HEAVY_BULK = 5,
  HEAVY_BULK_ROWS = 8_000;
const LIGHT_BULK = 295,
  LIGHT_BULK_ROWS = 30;
const BEST_BOUND_MS = 150;
const RUNS = 10;
/** The test's clock: every timestamp is relative to it. */
const NOW = Date.UTC(2026, 9, 2, 12);

let db: Db;
let bulkContacts = 0;
beforeAll(() => {
  db = open(':memory:');
  const account = ensureSourceAccount(db, 'gmail', 'bench@example.test');
  const record =
    db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
  VALUES(?,?,?,'gmail',1,'',1,'','live')`);
  const party =
    db.prepare(`INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_timestamp,source_context,
  self,resource,source_revision,connection_generation,display_name,identity_kind,identity_value) VALUES(?,0,?,'email',?,?,?,'work',0,0,1,0,?,'email',?)`);
  const contact = db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)');
  const identity =
    db.prepare(`INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,entity_kind,entity_reason,first_seen_at,updated_at)
  VALUES(?,?,?,?,'record',?,?,1,1)`);
  // Contacts 0..999 hold a card; the first HEAVY_PEOPLE of them have thousands
  // of records. Sender-only bulk senders follow the card holders; the rest are
  // ordinary people who both send and receive.
  const cards = CONTACTS / 2,
    bulkEnd = cards + HEAVY_BULK + LIGHT_BULK;
  const rowsFor = (i: number): number =>
    i < HEAVY_PEOPLE
      ? HEAVY_PEOPLE_ROWS
      : i >= cards && i < cards + HEAVY_BULK
        ? HEAVY_BULK_ROWS
        : i >= cards && i < bulkEnd
          ? LIGHT_BULK_ROWS
          : 0;
  let assigned = 0;
  for (let i = 0; i < CONTACTS; i++) assigned += rowsFor(i);
  const ordinary = CONTACTS - HEAVY_PEOPLE - HEAVY_BULK - LIGHT_BULK;
  const each = Math.floor((PARTICIPANT_ROWS - assigned) / ordinary);
  let leftover = PARTICIPANT_ROWS - assigned - each * ordinary;
  let n = 0;
  db.transaction(() => {
    for (let i = 0; i < CONTACTS; i++) {
      const bulk = i >= cards && i < bulkEnd;
      let rows = rowsFor(i);
      if (rows === 0) {
        rows = each + (leftover > 0 ? 1 : 0);
        if (leftover > 0) leftover--;
      }
      const name = bulk ? `Newsletter ${i}` : `Person ${i}`,
        email = `${bulk ? 'digest' : 'person'}${i}@example.test`;
      contact.run(`c${i}`, name);
      const oneWayBulk = bulk && rows >= BULK_MIN_RECORDS;
      identity.run(
        'email',
        email,
        `c${i}`,
        name,
        oneWayBulk ? 'service' : 'person',
        i < cards ? 'card' : oneWayBulk ? 'one-way-bulk' : 'person',
      );
      if (i < cards) identity.run('card', `apple-contacts:card${i}`, `c${i}`, name, 'person', 'card');
      if (bulk) bulkContacts++;
      for (let r = 0; r < rows; r++, n++) {
        record.run(`gmail:r${n}`, account.id, `r${n}`);
        // An ordinary person receives every third record; a bulk sender never does.
        party.run(`gmail:r${n}`, !bulk && r % 3 === 2 ? 'to' : 'sender', email, email, NOW - n * 60_000, name, email);
      }
    }
  })();
  expect(n).toBe(PARTICIPANT_ROWS);
});
afterAll(() => db.close());

function timings(run: () => unknown): { best: number; p50: number; p95: number } {
  run(); // warm the statement cache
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

it(`lists the first People page with its counts over ${PARTICIPANT_ROWS.toLocaleString()} participant rows within ${BEST_BOUND_MS} ms at best`, () => {
  const page = listContactsPage(db, { limit: 50, counts: true });
  expect(page.counts).toEqual({ all: CONTACTS, people: CONTACTS - bulkContacts, services: bulkContacts });
  const timing = timings(() => listContactsPage(db, { limit: 50, counts: true }));
  // Aggregates only: counts and milliseconds.
  console.log('people-page-latency', {
    contacts: CONTACTS,
    participantRows: PARTICIPANT_ROWS,
    bulkContacts,
    ...timing,
  });
  expect(timing.best).toBeLessThanOrEqual(BEST_BOUND_MS);
});

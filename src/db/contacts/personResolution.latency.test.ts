/**
 * The people resolver's latency bound (read-contacts-through-identities, task
 * 6.1): 50,000 identities, a few bulk senders with thousands of records each,
 * p95 at most 100 ms (run alone, see P95_MS) for a two-letter prefix and for a full address, and never
 * more than RESOLVER_CANDIDATES Contacts reach the costly stage-2 reads. Logs
 * aggregate timings only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { searchKeyFor } from './contactIdentityNames';
import { resolvePeople, RESOLVER_CANDIDATES } from './personResolution';
import { currentSourceContactStats } from './contacts';
import { searchCurrentSources } from '../search';

const IDENTITIES = 50_000;
const BULK_SENDERS = 5;
const BULK_RECORDS = 2_000;
/** The user's bound (2026-09-26): 100 ms at p95 is acceptable for Search as you type. */
const P95_BOUND_MS = 100;
/**
 * `npm test` leaves this file out (vitest.config.ts); `npm run test:latency`
 * runs it with the other latency files, one at a time, at the default bound,
 * five times the user's, which still fails a pathological regression. The
 * strict bound runs on its own:
 * `BRIEF_LATENCY=1 BRIEF_RESOLVER_LATENCY_QA=1 npx vitest run src/db/contacts/personResolution.latency.test.ts`.
 */
const P95_MS = process.env.BRIEF_RESOLVER_LATENCY_QA === '1' ? P95_BOUND_MS : 5 * P95_BOUND_MS;
const FIRST = [
  'Ana',
  'Teresa',
  'Ted',
  'Bruno',
  'Carla',
  'Diego',
  'Elena',
  'Felipe',
  'Gita',
  'Hugo',
  'Iris',
  'Joana',
  'Tereza',
  'Luis',
  'Marta',
  'Nuno',
];
const LAST = ['Costa', 'Lima', 'Souza', 'Reis', 'Melo', 'Teles', 'Pires', 'Rocha', 'Dias', 'Nunes', 'Moura', 'Tavares'];

let db: Db;
beforeAll(() => {
  db = open(':memory:');
  const account = ensureSourceAccount(db, 'gmail', 'bench@example.test');
  const record =
    db.prepare(`INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES(?,?,?,'gmail',1,'',1,'','live')`);
  const party =
    db.prepare(`INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_timestamp,source_context,
    self,resource,source_revision,connection_generation,display_name,identity_kind,identity_value) VALUES(?,0,'sender','email',?,?,?,'work',0,0,1,0,?,'email',?)`);
  const contact = db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)');
  const identity =
    db.prepare(`INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,entity_kind,search_key,first_seen_at,updated_at)
    VALUES('email',?,?,?,'record',?,?,1,1)`);
  db.transaction(() => {
    for (let i = 0; i < IDENTITIES; i++) {
      const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;
      const email = `${name.toLowerCase().replace(' ', '.')}${i}@example.test`;
      contact.run(`c${i}`, name);
      identity.run(email, `c${i}`, name, 'person', searchKeyFor({ kind: 'email', value: email }, name));
      record.run(`gmail:r${i}`, account.id, `r${i}`);
      party.run(`gmail:r${i}`, email, email, 1_000 + i, name, email);
    }
    for (let b = 0; b < BULK_SENDERS; b++) {
      const email = `news${b}@teletext.test`,
        name = `Teletext News${b}`;
      contact.run(`bulk${b}`, name);
      identity.run(email, `bulk${b}`, name, 'service', searchKeyFor({ kind: 'email', value: email }, name));
      for (let r = 0; r < BULK_RECORDS; r++) {
        record.run(`gmail:b${b}-${r}`, account.id, `b${b}-${r}`);
        party.run(`gmail:b${b}-${r}`, email, email, 2_000 + r, name, email);
      }
    }
  })();
});
afterAll(() => db.close());

async function p95(run: () => unknown, times = 40): Promise<{ p50: number; p95: number }> {
  await run(); // warm the statement cache
  const samples: number[] = [];
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    await run();
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  return { p50: samples[Math.floor(times * 0.5)]!, p95: samples[Math.floor(times * 0.95)]! };
}

it(`resolves a two-letter prefix and a full address over ${IDENTITIES.toLocaleString()} identities within ${P95_MS} ms at p95`, async () => {
  const seen: number[] = [];
  const stats: typeof currentSourceContactStats = (d, now, ids) => {
    seen.push(ids?.length ?? 0);
    return currentSourceContactStats(d, now, ids);
  };
  const prefix = await p95(() => resolvePeople(db, 'te', 'US', { limit: 8, stats }));
  const full = await p95(() => resolvePeople(db, 'teresa.costa1@example.test', 'US', { limit: 8, stats }));
  const name = await p95(() => resolvePeople(db, 'ana cos', 'US', { limit: 8, stats }));
  // The whole Search composition, with an engine that answers at once.
  const engine = {
    query: async () => ({ hits: [], modeRequested: 'hybrid' as const, modeUsed: 'lexical' as const, indexing: false }),
  };
  const search = await p95(() => searchCurrentSources(db, 'te', engine, undefined, { region: 'US' }));
  // Aggregates only: counts and milliseconds, never a name or address.
  console.log('resolver-latency', {
    identities: IDENTITIES + BULK_SENDERS,
    prefix,
    full,
    name,
    search,
    maxStage2: Math.max(...seen),
  });
  expect(search.p95).toBeLessThanOrEqual(P95_MS);
  expect(Math.max(...seen)).toBeLessThanOrEqual(RESOLVER_CANDIDATES);
  expect(prefix.p95).toBeLessThanOrEqual(P95_MS);
  expect(full.p95).toBeLessThanOrEqual(P95_MS);
  const out = resolvePeople(db, 'te', 'US', { limit: 8 });
  expect(out.truncated).toBe(true);
  expect(out.people.every((p) => p.kind === 'person')).toBe(true);
  expect(resolvePeople(db, 'teresa.costa1@example.test', 'US', { limit: 8 }).people.map((p) => p.contactId)).toEqual([
    'c1',
  ]);
});

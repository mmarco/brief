/**
 * A Contact's conversation page budget (redesign-contact-page, task 1.8): one
 * Contact with 600 Gmail records of 6 KB bodies, each copied to five people,
 * read 50 at a time as the reader worker reads it, with party names, excerpts
 * and attachment facts. p95 at most CONVERSATION_PAGE_BOUND_MS run alone:
 * `BRIEF_LATENCY=1 BRIEF_CONVERSATION_LATENCY_QA=1 npx vitest run src/db/contacts/contactConversation.latency.test.ts`.
 * `npm test` leaves this file out (vitest.config.ts); `npm run test:latency`
 * runs it at a default bound five times looser, which fails only a
 * pathological regression. Logs aggregate timings only.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection } from '../source/sourceProjection';
import { stepContactProjection } from './contactProjection';
import { listContactInteractions } from './contactRelations';

const RECORDS = 600;
const CONVERSATION_PAGE_BOUND_MS = 60;
const P95_MS =
  process.env.BRIEF_CONVERSATION_LATENCY_QA === '1' ? CONVERSATION_PAGE_BOUND_MS : 5 * CONVERSATION_PAGE_BOUND_MS;

let db: Db;
let contactId: string;
beforeAll(async () => {
  db = open(':memory:');
  const account = ensureSourceAccount(db, 'gmail', 'me@example.test');
  db.transaction(() => {
    for (let n = 0; n < RECORDS; n++) {
      const payload = fixturePayload(`m${n}`, 'gmail');
      if (payload.source !== 'gmail') throw Error('fixture');
      Object.assign(payload, {
        timestamp: 1_000_000 + n,
        body: `Paragraph ${n}. `.repeat(400),
        participants: [
          { role: 'sender', kind: 'email', value: n % 2 ? 'me@example.test' : 'ana@studio.test' },
          { role: 'to', kind: 'email', value: n % 2 ? 'ana@studio.test' : 'me@example.test' },
          ...[1, 2, 3, 4, 5].map((k) => ({ role: 'cc' as const, kind: 'email' as const, value: `cc${k}@studio.test` })),
        ],
      });
      const record: SourceRecord = {
        id: `gmail:m${n}`,
        account_id: account.id,
        native_key: payload.nativeKey,
        kind: 'gmail',
        revision: 1,
        input_hash: '',
        payload_hash: '',
        normalization_version: 1,
        state: 'live',
      };
      putSourceRecord(db, record);
      RETRIEVAL_REPOSITORIES.gmail.write(db, record, { payload, normalized: normalizeContent(payload) });
      enqueueProjection(db, record, 0);
    }
  })();
  for (let n = 0; n < 400; n++) await stepContactProjection(db, 'US');
  contactId = db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@studio.test'")
    .pluck()
    .get() as string;
}, 120_000);
afterAll(() => db.close());

it('reads an enriched 50-record conversation page within its budget', () => {
  const times: number[] = [];
  let cursor: string | null = null,
    rows = 0;
  for (let run = 0; run < 24; run++) {
    const started = performance.now();
    const page = listContactInteractions(db, contactId, cursor ? { limit: 50, cursor } : { limit: 50 });
    times.push(performance.now() - started);
    rows += page.items.length;
    cursor = page.nextCursor;
  }
  expect(rows).toBeGreaterThan(RECORDS);
  const sorted = [...times].sort((a, b) => a - b);
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
  console.info(
    `[conversation-latency] pages=${times.length} p50=${sorted[Math.floor(sorted.length / 2)]!.toFixed(1)}ms p95=${p95.toFixed(1)}ms`,
  );
  expect(p95).toBeLessThanOrEqual(P95_MS);
});

/** Synthetic-only Settings query diagnostic. Never accepts a profile path. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db/index';
import { seedRecord } from '../src/db/rag/testing';
import { inspectionSummaries } from '../src/db/source/sourceInspection';
import { setChatCoverage } from '../src/db/whatsapp/whatsappAccounts';
import { listSourceSyncSnapshots } from '../src/db/source/sourceSyncStatus';
const keep = process.argv.includes('--keep-test-profile');
const dir = mkdtempSync(join(tmpdir(), 'brief-settings-probe-'));
const db = open(join(dir, 'brief.db'));
let succeeded = false;
try {
  const count = 2000,
    body = 'Synthetic mail body. '.repeat(1024);
  db.transaction(() => {
    for (let i = 0; i < count; i++)
      for (const source of ['gmail', 'apple-mail'] as const)
        seedRecord(db, source, String(i), {
          edit: (p) => {
            p.body = body;
          },
        });
  })();
  if (keep) {
    const record = seedRecord(db, 'whatsapp', 'settings-history');
    setChatCoverage(db, record.account_id, 'fixture-chat', 'unanswered', { now: Date.now(), oldestAt: null });
    // This test targets status reads, not projection work. No worker owes a synthetic ingestion.
    db.prepare('DELETE FROM source_projection_work').run();
  }
  const measure = (name: string, fn: () => unknown) => {
    const start = performance.now();
    fn();
    console.log(
      JSON.stringify({ name, ms: Math.round(performance.now() - start), records: count * 2, bodyChars: body.length }),
    );
  };
  measure('all-source summaries', () => inspectionSummaries(db));
  measure('sync snapshots', () => listSourceSyncSnapshots(db, Date.now()));
  measure('record counts', () =>
    db.prepare("SELECT account_id,count(*) FROM source_records WHERE state='live' GROUP BY account_id").all(),
  );
  for (const source of ['gmail', 'apple_mail'])
    console.log(
      JSON.stringify({
        name: `${source} summary plan`,
        plan: db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT count(*),sum(normalized_status IN ('partial','failed')) FROM ${source}_messages WHERE account_id=?`,
          )
          .all('synthetic'),
      }),
    );
  succeeded = true;
  if (keep) console.log(JSON.stringify({ profile: dir }));
} finally {
  db.close();
  if (!keep || !succeeded) rmSync(dir, { recursive: true, force: true });
}

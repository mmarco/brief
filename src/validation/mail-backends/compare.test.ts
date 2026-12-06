import { it, expect } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { open } from '../../db';
import { createRun, removeRunDirectory } from './run';
import { corpus, NOW, attachmentDigests, type MailCase } from './corpus';
import { gmailFixtureClient, appleFixture } from './fixtures';
import { gmailBaseline, appleBaseline } from './baselines';
import { NORMALIZATION_VERSION } from '../../shared/node/contentNormalization';

type Field = { caseId: string; lane: string; field: string; status: 'pass' | 'fail' | 'unsupported'; reason: string };
function evaluate(root: string, cases: MailCase[], lane: 'gmail' | 'apple-mail'): Field[] {
  const prefix = lane === 'gmail' ? 'gmail' : 'apple_mail',
    db = open(join(root, lane, 'source.db'));
  const results: Field[] = [];
  try {
    for (const c of cases) {
      const record = db
        .prepare(
          `SELECT m.* FROM ${prefix}_messages m JOIN ${prefix}_message_headers h ON h.record_id=m.record_id WHERE h.name='X-Brief-Case' AND h.value=?`,
        )
        .get(c.id) as
        | {
            record_id: string;
            body: string;
            normalized_body: string;
            body_status: string;
            received_at: number | null;
            sent_at: number | null;
            context: string;
            title: string | null;
          }
        | undefined;
      const excluded =
        (lane === 'gmail' && (c.labels.includes('SPAM') || c.labels.includes('TRASH') || c.local === 'local-only')) ||
        (lane === 'apple-mail' && (c.folder === 'Junk' || c.received === null));
      const check = (field: string, match: boolean) =>
        results.push({
          caseId: c.id,
          lane,
          field,
          status: match ? 'pass' : 'fail',
          reason: match ? 'equal' : 'different',
        });
      if (lane === 'apple-mail' && c.local === 'missing') {
        // Missing MIME cannot contain X-Brief-Case; query the preserved title from Envelope Index.
        const missing = db.prepare(`SELECT body_status FROM ${prefix}_messages WHERE title=?`).get(c.id) as
          { body_status: string } | undefined;
        check('availability', missing?.body_status === 'not-downloaded');
        continue;
      }
      if (c.id === 'case-48' && lane === 'apple-mail') {
        const malformed = db.prepare(`SELECT body_status FROM ${prefix}_messages WHERE title=?`).get(c.id) as
          { body_status: string } | undefined;
        check('malformed-availability', Boolean(malformed) && malformed?.body_status !== 'ok');
        continue;
      }
      check('presence', Boolean(record) !== excluded);
      if (!record) continue;
      check('received-date', record.received_at === c.received);
      check('sent-date', record.sent_at === (c.sent ? Date.parse(c.sent) : null));
      check(
        'context',
        record.context === (c.id === 'case-40' ? 'work' : c.id === 'case-41' ? 'ambiguous' : 'personal'),
      );
      if (c.expected.body !== null) {
        check('raw-body', record.body === c.expected.body);
        check('normalized-body', record.normalized_body === c.expected.normalized);
      }
      if (c.id === 'case-44') check('body-availability-partial', record.body_status === 'partial');
      const repeated = db
        .prepare(
          `SELECT value FROM ${prefix}_message_headers WHERE record_id=? AND lower(name)='x-trace' ORDER BY ordinal`,
        )
        .all(record.record_id);
      if (c.id === 'case-06')
        check(
          'ordered-headers',
          JSON.stringify(repeated) === JSON.stringify([{ value: 'first' }, { value: 'second' }]),
        );
      if (c.id === 'case-07') {
        const roles = db
          .prepare(`SELECT role FROM ${prefix}_message_participants WHERE record_id=? ORDER BY ordinal`)
          .all(record.record_id);
        check(
          'roles',
          JSON.stringify(roles) === JSON.stringify(['sender', 'to', 'cc', 'bcc'].map((role) => ({ role }))),
        );
      }
      const expected = attachmentDigests(c);
      const actual = db
        .prepare(
          `SELECT d.byte_count bytes,d.digest sha256,d.state FROM ${prefix}_attachment_downloads d JOIN ${prefix}_attachments a ON a.id=d.attachment_id WHERE a.record_id=? AND a.body_format IS NULL ORDER BY a.part_key`,
        )
        .all(record.record_id) as { bytes: number; sha256: string; state: string }[];
      check('attachment-count', actual.length === expected.length);
      check(
        'attachment-bytes',
        expected.every(
          (f, i) => actual[i]?.state === 'downloaded' && actual[i]?.bytes === f.bytes && actual[i]?.sha256 === f.sha256,
        ),
      );
    }
  } finally {
    db.close();
  }
  return results;
}
it('records field-level baseline findings without redefining the independent oracle', async () => {
  const run = createRun('a'.repeat(40));
  try {
    const all = corpus(true);
    // A malformed Gmail internal date rejects the acquisition page. Test it in isolation below.
    const cases = all.filter((c) => c.id !== 'case-17');
    await gmailBaseline(run, gmailFixtureClient(run, cases, 'a'), 'fixture-a@gmail.com', NOW);
    await gmailBaseline(run, gmailFixtureClient(run, cases, 'b'), 'fixture-b@gmail.com', NOW);
    await appleBaseline(run, await appleFixture(run, all), NOW);
    const results = [...evaluate(run.root, cases, 'gmail'), ...evaluate(run.root, all, 'apple-mail')];
    expect(results.length).toBeGreaterThan(400);
    // Harness execution succeeding is distinct from field parity. Do not assert all-pass.
    const artifact = process.env.BRIEF_MAIL_COMPARISON_RESULTS;
    if (artifact) {
      // Only a developer-selected repo report file may receive this synthetic, value-free result.
      if (artifact !== 'docs/validation/nextcloud-mail-baseline.json') throw new Error('unexpected-report-path');
      mkdirSync('docs/validation', { recursive: true });
      writeFileSync(
        artifact,
        JSON.stringify(
          {
            schema: 1,
            corpus: 'mail-comparison-v1',
            normalizer: NORMALIZATION_VERSION,
            evidence: 'fixture-drivers',
            results,
          },
          null,
          2,
        ) + '\n',
      );
    }
    console.log(JSON.stringify({ baselineFields: results.length, failed: results.filter((x) => x.status === 'fail') }));
  } finally {
    removeRunDirectory(run);
  }
}, 120000);
it('reports missing Gmail internalDate as an acquisition error, not empty success', async () => {
  const run = createRun('a'.repeat(40));
  try {
    await expect(
      gmailBaseline(run, gmailFixtureClient(run, [corpus()[16]!], 'a'), 'fixture-a@gmail.com', NOW),
    ).rejects.toThrow('gmail-missing-internal-date');
  } finally {
    removeRunDirectory(run);
  }
});

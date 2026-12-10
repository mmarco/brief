import { it, expect } from 'vitest';
import { join } from 'node:path';
import { open } from '../../db';
import { createRun, removeRunDirectory } from './run';
import { corpus, NOW } from './corpus';
import { gmailFixtureClient, gmailResource, crosswalk } from './fixtures';
import { gmailBaseline } from './baselines';
it('maps corpus headers and MIME payloads before invoking the driver', async () => {
  const run = createRun('a'.repeat(40));
  try {
    const cases = corpus();
    const headers = gmailResource(cases[5]!, 5).message.payload.headers!;
    expect(headers.filter((h) => h.name === 'X-Trace').map((h) => h.value)).toEqual(['first', 'second']);
    expect(gmailResource(cases[16]!, 16).message.internalDate).toBeUndefined();
    expect(crosswalk(cases[13]!, 13).gmail).not.toBe(crosswalk(cases[14]!, 14).gmail);
    expect(crosswalk(cases[13]!, 0)).toEqual(crosswalk(cases[13]!, 13));
  } finally {
    removeRunDirectory(run);
  }
});
it('runs controlled binary attachments through the real Gmail source driver and durable file jobs', async () => {
  const run = createRun('a'.repeat(40));
  try {
    const cases = [corpus()[3]!];
    await gmailBaseline(run, gmailFixtureClient(run, cases, 'a'), 'fixture-a@gmail.com', NOW);
    for (const [lane, prefix] of [['gmail', 'gmail']] as const) {
      const db = open(join(run.root, lane, 'source.db'));
      try {
        expect(db.prepare(`SELECT body,normalized_body FROM ${prefix}_messages`).get()).toEqual({
          body: 'Hello fixture.',
          normalized_body: 'Hello fixture.',
        });
        const file = db
          .prepare(
            `SELECT d.state,d.byte_count,d.digest FROM ${prefix}_attachment_downloads d JOIN ${prefix}_attachments a ON a.id=d.attachment_id WHERE a.filename='file.bin'`,
          )
          .get();
        expect(file).toMatchObject({ state: 'downloaded', byte_count: 5 });
      } finally {
        db.close();
      }
    }
  } finally {
    removeRunDirectory(run);
  }
});

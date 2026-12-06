import { it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { open } from '../../db';
import { createRun, removeRunDirectory } from './run';
import { corpus, NOW } from './corpus';
import { gmailFixtureClient, appleFixture, gmailResource, crosswalk } from './fixtures';
import { gmailBaseline, appleBaseline } from './baselines';
it('maps corpus headers, MIME payloads and role-aware Apple rows before invoking drivers', async () => {
  const run = createRun('a'.repeat(40));
  try {
    const cases = corpus();
    const headers = gmailResource(cases[5]!, 5).message.payload.headers!;
    expect(headers.filter((h) => h.name === 'X-Trace').map((h) => h.value)).toEqual(['first', 'second']);
    expect(gmailResource(cases[16]!, 16).message.internalDate).toBeUndefined();
    expect(crosswalk(cases[13]!, 13).gmail).not.toBe(crosswalk(cases[14]!, 14).gmail);
    expect(crosswalk(cases[13]!, 0)).toEqual(crosswalk(cases[13]!, 13));
    const index = await appleFixture(run, [cases[6]!, cases[17]!]);
    const db = new Database(index, { readonly: true });
    try {
      expect(db.prepare('SELECT type FROM recipients WHERE message=7 ORDER BY type').all()).toEqual([
        { type: 0 },
        { type: 1 },
        { type: 2 },
      ]);
      expect(db.prepare('SELECT CAST(message_id AS TEXT) id FROM messages WHERE ROWID=18').get()).toEqual({
        id: '9223372036854775806',
      });
    } finally {
      db.close();
    }
  } finally {
    removeRunDirectory(run);
  }
});
it('runs controlled binary attachments through both real source drivers and durable file jobs', async () => {
  const run = createRun('a'.repeat(40));
  try {
    const cases = [corpus()[3]!];
    await gmailBaseline(run, gmailFixtureClient(run, cases, 'a'), 'fixture-a@gmail.com', NOW);
    await appleBaseline(run, await appleFixture(run, cases), NOW);
    for (const [lane, prefix] of [
      ['gmail', 'gmail'],
      ['apple-mail', 'apple_mail'],
    ] as const) {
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

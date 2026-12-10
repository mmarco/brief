import { it, expect } from 'vitest';
import { join } from 'node:path';
import { open } from '../../db';
import { createRun, removeRunDirectory } from './run';
import { gmailBaseline } from './baselines';
import { createGmailFixture, FIXTURE_SELF_EMAIL } from '../../connectors/gmail/test-fixtures';
it('runs the Gmail source driver against a run-owned DB and file jobs', async () => {
  const run = createRun('a'.repeat(40)),
    now = 1789819200000;
  try {
    const client = createGmailFixture({ nowMs: () => now }).client();
    expect((await gmailBaseline(run, client, FIXTURE_SELF_EMAIL, now)).contentSeen).toBe(6);
    const db = open(join(run.root, 'gmail', 'source.db'));
    try {
      expect(db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 6 });
    } finally {
      db.close();
    }
  } finally {
    removeRunDirectory(run);
  }
});

import { it, expect } from 'vitest';
import { join } from 'node:path';
import { open } from '../../db';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { runGmailSource } from '../../main/gmailSourceDriver';
import { GmailHistoryExpiredError } from '../../connectors/gmail/gog-client';
import { createRun, removeRunDirectory } from './run';
import { corpus, NOW } from './corpus';
import { gmailFixtureClient } from './fixtures';
import { gmailBaseline } from './baselines';
it(
  'converges actual Gmail storage across replay, arrival, metadata/move, deletion, narrow window and expired history',
  async () => {
    const run = createRun('a'.repeat(40));
    const first = corpus()[0]!,
      arrival = corpus()[1]!;
    const read = () => {
      const db = open(join(run.root, 'gmail', 'source.db'));
      try {
        // Current messages: a verified deletion keeps its row, retained as Deleted at source.
        return db
          .prepare(
            "SELECT m.message_id,m.title,m.body FROM gmail_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' ORDER BY m.message_id",
          )
          .all();
      } finally {
        db.close();
      }
    };
    try {
      await gmailBaseline(run, gmailFixtureClient(run, [first], 'a'), 'fixture-a@gmail.com', NOW);
      const original = read();
      await gmailBaseline(run, gmailFixtureClient(run, [first], 'a'), 'fixture-a@gmail.com', NOW);
      expect(read()).toEqual(original);
      await gmailBaseline(
        run,
        gmailFixtureClient(run, [first, arrival], 'a', { ids: ['fixture2'], revision: '200' }),
        'fixture-a@gmail.com',
        NOW,
      );
      expect(read()).toHaveLength(2);
      const changed = { ...first, labels: ['Archive'], headers: [{ name: 'Subject', value: 'Moved fixture' }] };
      await gmailBaseline(
        run,
        gmailFixtureClient(run, [changed, arrival], 'a', { ids: ['fixture1'], revision: '300' }),
        'fixture-a@gmail.com',
        NOW,
      );
      expect(read()).toContainEqual({ message_id: 'fixture1', title: 'Moved fixture', body: 'Hello fixture.' });
      await gmailBaseline(
        run,
        gmailFixtureClient(run, [changed], 'a', { ids: ['fixture2'], revision: '400' }),
        'fixture-a@gmail.com',
        NOW,
      );
      expect(read()).toHaveLength(1);
      const db = open(join(run.root, 'gmail', 'source.db'));
      try {
        const account = activateGmail(db, 'fixture-a@gmail.com', 0);
        await runGmailSource(db, gmailFixtureClient(run, [changed], 'a'), account, {
          days: 90,
          now: () => NOW + 180 * 86400000,
          workDomains: [],
          signal: new AbortController().signal,
        });
      } finally {
        db.close();
      }
      expect(read()).toHaveLength(1);
      const client = gmailFixtureClient(run, [changed], 'a');
      const history = client.sourceHistory.bind(client);
      let firstHistory = true;
      client.sourceHistory = async (...args) => {
        if (firstHistory) {
          firstHistory = false;
          throw new GmailHistoryExpiredError();
        }
        return history(...args);
      };
      await gmailBaseline(run, client, 'fixture-a@gmail.com', NOW);
      expect(read()).toHaveLength(1);
    } finally {
      removeRunDirectory(run);
    }
  },
  process.platform === 'win32' ? 30000 : 5000,
);

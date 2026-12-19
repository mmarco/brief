/**
 * The Slack download queue (make-source-imports-resilient 16.1, D9): a file that failed for a reason of its own goes
 * behind the waiting files and is tried again by itself after the wait of D6.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { catalogEntry, party, slackHarness, slackMessage, type SlackHarness } from '../testing/slack';
import { getSourceConnection } from '../source/sourceAccounts';
import { changeSlackFile, pendingSlackFile, slackFileEngine } from './slackFiles';
import { deferOlderSlackFiles } from './slackFiles';
import { setAutomaticDownloadPolicy } from '../../shared/web/messageAttachmentSize';

const HOUR = 3_600_000;
let t: SlackHarness;

beforeEach(() => {
  t = slackHarness([catalogEntry('C1', 'channel')]);
  const base = Math.floor(Date.now() / 1000) - 10_000;
  t.send(
    ['F0OLDER', 'F0NEWEST'].map((key, i) =>
      slackMessage({
        conversation: 'C1',
        ts: `${base + i}.000100`,
        from: party('U1ANA', 'Ana'),
        attachments: [
          {
            key,
            name: `${key}.txt`,
            title: key,
            mimeType: 'text/plain',
            size: 5,
            mode: 'hosted',
            downloadable: true,
            externalUrl: null,
          },
        ],
      }),
    ),
  );
});
afterEach(() => t.db.close());

it('does not enqueue earlier on-demand files when the limit rises', () => {
  const id = idOf('F0OLDER');
  t.db.prepare("UPDATE slack_attachment_downloads SET state='on-demand' WHERE attachment_id=?").run(id);
  try {
    setAutomaticDownloadPolicy({ slack: 100 });
    expect(deferOlderSlackFiles(t.db, t.account, Date.now())).toBe(0);
    expect(t.db.prepare('SELECT state FROM slack_attachment_downloads WHERE attachment_id=?').get(id)).toEqual({
      state: 'on-demand',
    });
  } finally {
    setAutomaticDownloadPolicy({});
  }
});

const idOf = (key: string): string =>
  (t.db.prepare('SELECT id FROM slack_attachments WHERE attachment_key=?').get(key) as { id: string }).id;
const updatedAt = (id: string): number =>
  (
    t.db.prepare('SELECT updated_at FROM slack_attachment_downloads WHERE attachment_id=?').get(id) as {
      updated_at: number;
    }
  ).updated_at;

// Value: protects=1 file that Slack does not give goes behind the waiting files and is tried again after the wait;
// fails_when=the failed file stays failed for ever, or comes before a waiting file;
// why_new=make-source-imports-resilient 16.1 (D9); seam=none
it('puts a file that failed with an item code behind the waiting files, and gives it its next try after the wait', () => {
  const newest = idOf('F0NEWEST'),
    older = idOf('F0OLDER');
  const generation = getSourceConnection(t.db, t.account).generation;
  const claim = (tag: string) =>
    slackFileEngine.claim(t.db, newest, generation, `${t.account}/${tag}.tmp`, `${t.account}/${tag}`);
  const now = Date.now();
  expect(pendingSlackFile(t.db, t.account, now)?.id).toBe(newest);
  slackFileEngine.fail(t.db, claim('one'), 'slack-file-read-failed');
  const failedAt = updatedAt(newest);
  expect(pendingSlackFile(t.db, t.account, failedAt)?.id).toBe(older);
  expect(pendingSlackFile(t.db, t.account, failedAt + HOUR)?.id).toBe(older);
  changeSlackFile(t.db, older, 'cancel');
  expect(pendingSlackFile(t.db, t.account, failedAt + HOUR - 1)).toBeUndefined();
  expect(pendingSlackFile(t.db, t.account, failedAt + HOUR)?.id).toBe(newest);
  slackFileEngine.fail(t.db, claim('two'), 'slack-file-read-failed');
  const again = updatedAt(newest);
  expect(pendingSlackFile(t.db, t.account, again + 2 * HOUR - 1)).toBeUndefined();
  expect(pendingSlackFile(t.db, t.account, again + 2 * HOUR)?.id).toBe(newest);
});

it('leaves a file that failed for a reason of the source to the next pass, as before', () => {
  const newest = idOf('F0NEWEST');
  const generation = getSourceConnection(t.db, t.account).generation;
  slackFileEngine.fail(
    t.db,
    slackFileEngine.claim(t.db, newest, generation, `${t.account}/x.tmp`, `${t.account}/x`),
    'slack-offline',
  );
  expect(pendingSlackFile(t.db, t.account, Date.now() + 30 * 24 * HOUR)?.id).toBe(idOf('F0OLDER'));
});

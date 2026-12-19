/**
 * add-personal-test-profiles task 8.1 (design D10): a smoke run on a clone of the contributor's frozen personal
 * fixture. Opt-in: `BRIEF_PERSONAL_TESTS=1 npx playwright test --project=personal`.
 *
 * Each contributor's fixture differs, so the spec holds no fixture content. It takes every expectation from the
 * fixture's manifest and from the clone's own database at run time:
 * - the source list and each source's record count of the Content summaries equal the manifest's
 *   `contentBySourceKind`: the same summaries, added up by the same function at freeze time. `rowsBySourceKind` is no
 *   expectation: it counts registry rows that Content does not show (tombstones, Slack member profiles);
 * - the Inbox feed has the manifest's `inboxBySourceKind`: the rows of each source kind that the feed had at freeze
 *   time;
 * - one conversation of each shape that the manifest lists opens in its reader.
 *
 * Without a frozen fixture the run stops before an app starts, and the message names `npm run test:personal:setup`.
 * A fixture whose manifest has no `contentBySourceKind` or `inboxBySourceKind` (an earlier routine) fails both count
 * tests with a message that names the same command.
 * `BRIEF_PERSONAL_ROOT` can name a generated owned root in the temporary folder (e2e/helpers/personalProfiles.ts).
 */
import { test, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { shapeRecords, type ShapeRecord } from '../scripts/personal-profiles/sample';
import {
  contentCountsOf,
  inboxCountsOf,
  manifestContentCounts,
  manifestInboxCounts,
} from '../scripts/personal-profiles/contentCounts';
import { INBOX_FEED_SOURCES } from '../src/shared/web/sourceInspection';
import { openPersonalClone, type PersonalRun } from './helpers/personalLaunch';

test.describe.configure({ mode: 'serial' });

let run: PersonalRun;
/** One record of a conversation for each shape of the clone, found before the first test. */
let shapes: Partial<Record<string, ShapeRecord>> = {};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  run = await openPersonalClone();
  const db = new Database(join(run.clone.dir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    shapes = shapeRecords(db);
  } finally {
    db.close();
  }
});

test.afterAll(async () => {
  await run?.close();
});

test('the source list and the record counts match the manifest', async () => {
  const expected = manifestContentCounts(run.manifest);
  expect(Object.keys(expected).length).toBeGreaterThan(0);
  const summaries = await run.page.evaluate(() => window.brief.inspectionSummaries());
  expect(contentCountsOf(summaries)).toEqual(expected);
});

test('the Inbox lists the Inbox sources of the manifest', async () => {
  manifestInboxCounts(run.manifest);
  const feed = await run.page.evaluate(async () => {
    const rows: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await window.brief.listInboxFeed(cursor ? { limit: 50, cursor } : { limit: 50 });
      rows.push(...page.rows.map((row) => row.source));
      cursor = page.nextCursor;
    } while (cursor);
    return rows;
  });
  expect(feed.length).toBeGreaterThan(0);
  expect(inboxCountsOf(feed)).toEqual(manifestInboxCounts(run.manifest));
});

test('one conversation of each shape in the manifest opens', async () => {
  expect(run.manifest.shapes.length).toBeGreaterThan(0);
  const inbox: readonly string[] = INBOX_FEED_SOURCES;
  for (const shape of run.manifest.shapes) {
    await test.step(shape, async () => {
      const record = shapes[shape];
      expect(record, `the clone has a conversation with the shape ${shape}`).toBeDefined();
      const route = inbox.includes(record!.source)
        ? `/inbox?source=${record!.source}&account=${encodeURIComponent(record!.accountId)}&record=${encodeURIComponent(record!.recordId)}`
        : `/content/${encodeURIComponent(record!.recordId)}`;
      await run.page.evaluate((next) => {
        location.hash = next;
      }, route);
      await expect(
        run.page.getByTestId(inbox.includes(record!.source) ? 'inbox-conversation-reader' : 'content-detail'),
      ).toBeVisible({ timeout: 20_000 });
    });
  }
});

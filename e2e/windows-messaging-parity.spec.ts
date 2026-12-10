import { expect, test, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import { chooseDefaultSlackCorpus, defaultSlackCorpus } from './helpers/slackFixtureDefaultCorpus';
import { connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';

test.describe('Windows messaging source lifecycle', () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  for (const source of ['slack', 'whatsapp'] as const) {
    test(source + ' acquires held records, survives restart and respects explicit Keep/Delete', async () => {
      test.setTimeout(420_000);
      const profile = createTestProfile();
      let app: Awaited<ReturnType<typeof launchServices>> | undefined;
      const launch = () =>
        launchServices(profile.profileDir, {
          ...(source === 'slack' ? { BRIEF_SLACK_FIXTURE: '1' } : { BRIEF_WHATSAPP_FIXTURE: '1' }),
        });
      try {
        app = await launch();
        let page = await app.firstWindow();
        await page.waitForFunction(() => !!window.brief);
        // The fixture pages (add-browser-session-sources tasks 17.6 and 17.8): Slack with the removed default corpus
        // and #eng chosen, and the fixture WhatsApp Web.
        const fixtureApp = app as unknown as ElectronApplication;
        if (source === 'slack') {
          await connectSlackFixtureWith(fixtureApp, page, profile.profileDir, () =>
            addSlackCorpus(fixtureApp, SLACK_ACME.team, defaultSlackCorpus(Date.now())),
          );
          await chooseDefaultSlackCorpus(page, slackAccountId(profile.profileDir, SLACK_ACME), [
            'D1ANA',
            'G1TRIO',
            'C1DESIGN',
            'C3ENG',
          ]);
          await slackFirstImportDone(profile.profileDir);
        } else {
          await connectWhatsappFixtureWith(fixtureApp, page, profile.profileDir, []);
        }
        const summaries = () =>
          page.evaluate(
            async (source) => (await window.brief.inspectionSummaries()).filter((item) => item.source === source),
            source,
          );
        await expect
          .poll(async () => (await summaries()).reduce((n, row) => n + row.count, 0), { timeout: 60000 })
          .toBeGreaterThan(0);
        await expect
          .poll(async () => (await summaries()).some((row) => row.phase === 'complete'), { timeout: 60000 })
          .toBe(true);
        const held = (await summaries()).find((row) => row.accountId && row.count > 0)!;
        expect(held.accountId).toBeTruthy();
        const recordIds = (liveOnly = false): string[] => {
          const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
          try {
            return (
              db
                .prepare(
                  'SELECT id FROM source_records WHERE account_id=? ' +
                    (liveOnly ? "AND state='live' " : '') +
                    'ORDER BY id',
                )
                .all(held.accountId) as {
                id: string;
              }[]
            ).map((row) => row.id);
          } finally {
            db.close();
          }
        };
        const heldIds = recordIds();
        expect(heldIds.length).toBeGreaterThanOrEqual(held.count);
        const missingHeldIds = (): string[] => {
          const current = new Set(recordIds());
          return heldIds.filter((id) => !current.has(id));
        };
        await app.close();
        app = undefined;
        app = await launch();
        page = await app.firstWindow();
        await page.waitForFunction(() => !!window.brief);
        // A restarted source may commit arrivals before Disconnect settles.
        // Verify every previously held identity, independent of those arrivals.
        await expect.poll(missingHeldIds, { timeout: 30000 }).toEqual([]);
        const kept = await page.evaluate(
          ({ source, accountId }) => window.brief.disconnectConnector(source, { retention: 'keep', accountId }),
          { source, accountId: held.accountId! },
        );
        expect(kept.status).toBe('not-connected');
        expect(missingHeldIds()).toEqual([]);
        expect((await summaries()).find((row) => row.accountId === held.accountId)?.count).toBeGreaterThanOrEqual(
          held.count,
        );
        const deleted = await page.evaluate(
          ({ source, accountId }) => window.brief.disconnectConnector(source, { retention: 'delete', accountId }),
          { source, accountId: held.accountId! },
        );
        expect(deleted.status).toBe('not-connected');
        await expect
          .poll(async () => (await summaries()).reduce((n, row) => n + row.count, 0), { timeout: 30000 })
          .toBe(0);
        // Delete keeps opaque registry tombstones, never live source data.
        await expect.poll(() => recordIds(true), { timeout: 30000 }).toEqual([]);
      } finally {
        await app?.close();
        profile.cleanup();
      }
    });
  }
});

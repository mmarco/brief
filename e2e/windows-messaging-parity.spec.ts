import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';

test.describe('Windows messaging source lifecycle', () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  for (const source of ['slack', 'whatsapp'] as const) {
    test(source + ' acquires held records, survives restart and respects explicit Keep/Delete', async () => {
      test.setTimeout(180000);
      const profile = createTestProfile();
      let app: Awaited<ReturnType<typeof launchServices>> | undefined;
      const launch = () =>
        launchServices(profile.profileDir, {
          ...(source === 'slack' ? { BRIEF_SLACK_FIXTURE: '1' } : { BRIEF_WHATSAPP_FIXTURE: '1' }),
          BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
        });
      try {
        app = await launch();
        let page = await app.firstWindow();
        await page.waitForFunction(() => !!window.brief);
        if (source === 'slack') {
          await openSettings(page, 'slack');
          await page.getByTestId('add-slack-workspace').click();
          await page.getByTestId('slack-sign-in-start').click();
          // The picker opens when the user chooses it (show-import-progress D7).
          await page.getByTestId('slack-sign-in-choose').click({ timeout: 30000 });
          await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30000 });
          await page.getByTestId('slack-picker-C3ENG').check();
          await page.getByTestId('slack-picker-save').click();
        } else {
          await page.evaluate((source) => window.brief.connectConnector(source), source);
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

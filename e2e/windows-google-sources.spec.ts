import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';

test.describe('Windows Google fixture boundaries', () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  for (const fallback of [false, true]) {
    test(
      'Gmail acquisition, scope boundary, restart and Delete (' + (fallback ? 'in-process' : 'worker') + ')',
      async () => {
        test.setTimeout(120000);
        const profile = createTestProfile();
        let app: Awaited<ReturnType<typeof launchServices>> | undefined;
        const launch = () =>
          launchServices(profile.profileDir, {
            BRIEF_GMAIL_FIXTURE: '1',
            BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
            BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0',
          });
        try {
          app = await launch();
          let page = await app.firstWindow();
          await page.waitForFunction(() => !!window.brief);
          await page.evaluate(() => window.brief.connectConnector('gmail'));
          const summary = () =>
            page.evaluate(async () => {
              const row = (await window.brief.inspectionSummaries()).find((item) => item.source === 'gmail');
              return { count: row?.count, pending: row?.pendingAttachments, phase: row?.phase };
            });
          await expect.poll(summary, { timeout: 30000 }).toEqual({ count: 6, pending: 0, phase: 'complete' });
          const accountId = await page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((item) => item.source === 'gmail')!.accountId!,
          );
          expect(
            await page.evaluate(async () =>
              (await window.brief.listConnectorStatus()).find((item) => item.id === 'google-calendar'),
            ),
          ).toMatchObject({
            status: 'not-connected',
            accounts: [{ key: 'fixture-user@gmail.com', state: 'scope-missing' }],
          });
          expect(
            await page.evaluate(
              async () =>
                (await window.brief.inspectionSummaries()).find((item) => item.source === 'google-calendar')?.phase,
            ),
          ).toBe('access-not-granted');
          await app.close();
          app = undefined;
          app = await launch();
          page = await app.firstWindow();
          await page.waitForFunction(() => !!window.brief);
          await expect.poll(summary, { timeout: 30000 }).toMatchObject({ count: 6, pending: 0 });
          const after = await page.evaluate(
            ({ accountId }) => window.brief.disconnectConnector('gmail', { retention: 'delete', accountId }),
            { accountId },
          );
          expect(after.status).toBe('not-connected');
          await expect
            .poll(
              () =>
                page.evaluate(async () =>
                  (await window.brief.inspectionSummaries())
                    .filter((item) => item.source === 'gmail')
                    .reduce((total, item) => total + (item.count ?? 0), 0),
                ),
              { timeout: 30000 },
            )
            .toBe(0);
        } finally {
          await app?.close();
          profile.cleanup();
        }
      },
    );
  }
});

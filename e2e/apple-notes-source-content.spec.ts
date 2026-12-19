/**
 * Apple Notes through the iCloud session in fixture mode (add-browser-session-sources task 17.9): 1 Apple sign-in
 * imports the fixture note. Knowledge and Content show it with no stored identifier, Keep holds it over a restart, and
 * Delete removes it.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAppleFixture } from './helpers/appleBrowserFixture';
import { openContent } from './helpers/settings';

const CHECK_MS = 120_000;

test.skip(process.platform !== 'darwin', 'Apple Notes acquisition requires macOS');

test('Apple Notes import, source Content, restart, Keep and Delete in an isolated profile', async () => {
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-notes-e2e-'));
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_APPLE_NOTES_FIXTURE: '1' },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const stored = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.inspectionSummaries())
        .filter((s) => s.source === 'apple-notes')
        .reduce((n, s) => n + s.count, 0),
    );
  try {
    let page = await launch();
    expect(
      (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'apple-notes'),
    ).toMatchObject({ count: 0, phase: 'not-imported' });
    const state = await connectAppleFixture(app!, page, dir, 'apple-notes');
    expect(state.status, state.error).toBe('connected');
    await expect.poll(() => stored(page), { timeout: CHECK_MS }).toBe(1);
    // Knowledge: the note shows with its source, and no stored identifier. The account is the Apple Account: its address
    // is the account's own label.
    await page.evaluate(() => {
      location.hash = '#/knowledge?source=apple-notes';
    });
    const knowledgeRow = page.locator('.knowledge-row').filter({ hasText: 'Fixture note' }).first();
    await expect(knowledgeRow).toBeVisible();
    await expect(knowledgeRow.locator('.knowledge-row__meta')).toContainText('Apple Notes');
    await knowledgeRow.locator('.knowledge-row__open').click();
    const knowledgeDetail = page.getByTestId('knowledge-detail');
    await expect(knowledgeDetail).toBeVisible();
    await expect(knowledgeDetail).toContainText('Apple Notes');
    await expect(knowledgeDetail).not.toContainText(/Folder ID|Parent folder ID|Native note ID|Stored ID/);

    // Content: the note's reader, with its folder.
    await openContent(page);
    await page.getByRole('tab', { name: /Apple Notes/ }).click();
    await expect(page.getByText('1 stored items')).toBeVisible();
    await page.getByRole('link').filter({ hasText: 'Fixture note' }).first().click();
    await expect(page.locator('.source-document-reader--notes .content-detail__header h1')).toHaveText('Fixture note');
    await expect(
      page.locator('.source-document-reader--notes details.content-inspector__metadata'),
    ).not.toHaveAttribute('open');
    await expect(page.locator('.source-document-reader--notes [data-testid="notes-participants"]')).toHaveCount(0);
    await expect(page.getByTestId('content-body')).toContainText('A fixture note body.');
    expect(
      (
        await page.evaluate(async () => {
          const rows = await window.brief.listInspectedContent({
            source: 'apple-notes',
            limit: 1,
            accountId:
              (await window.brief.inspectionSummaries()).find((s) => s.source === 'apple-notes' && s.count > 0)
                ?.accountId ?? '',
          });
          return window.brief.inspectContent(rows.rows[0]!.id);
        })
      )?.fields,
    ).toEqual(expect.arrayContaining([{ label: 'Folder', value: 'Projects' }]));

    // Keep: the note stays over a restart.
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-notes', { retention: 'keep' }),
    );
    expect(disconnected.status, disconnected.error).toBe('not-connected');
    await app!.close();
    app = undefined;
    page = await launch();
    await expect.poll(() => stored(page)).toBe(1);

    // Delete: the note goes, and stays gone after a restart.
    const deleted = await page.evaluate(() => window.brief.deleteSourceData('apple-notes'));
    expect(deleted.status, deleted.error).toBe('not-connected');
    await expect.poll(() => stored(page)).toBe(0);
    await app!.close();
    app = undefined;
    page = await launch();
    expect(
      (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'apple-notes'),
    ).toMatchObject({ count: 0, enabled: false });
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

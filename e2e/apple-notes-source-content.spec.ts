import { test, expect } from '@playwright/test';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { openContent, openSettings } from './helpers/settings';

test('Apple Notes explicit Reimport, source Content, restart and Disconnect in an isolated profile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-notes-e2e-'));
  const env = { BRIEF_APPLE_NOTES_FIXTURE: '1' };
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  const sourcePath = join(dir, 'fixtures', 'apple-notes', 'NoteStore.sqlite');
  try {
    app = await launchServices(dir, env);
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect(
      (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'apple-notes'),
    ).toMatchObject({ count: 0, phase: 'not-imported' });
    const before = new Database(join(dir, 'brief.db'));
    expect(before.prepare("SELECT count(*) n FROM source_accounts WHERE source='apple-notes'").get()).toEqual({ n: 0 });
    before.close();
    await openSettings(page, 'apple');
    await page.getByTestId('connect-apple-notes').click();
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.inspectionSummaries()).filter((s) => s.source === 'apple-notes').map((s) => s.count),
        ),
      )
      .toEqual([1, 1]);
    // Connected: Reimport is in the app row's More menu.
    await expect(page.getByTestId('more-apple-notes')).toBeVisible();
    const noteAccountsDb = new Database(join(dir, 'brief.db'), { readonly: true });
    const noteAccountKeys = noteAccountsDb
      .prepare("SELECT account_key FROM source_accounts WHERE source='apple-notes'")
      .all() as Array<{ account_key: string }>;
    noteAccountsDb.close();
    expect(noteAccountKeys.length).toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '#/knowledge?source=apple-notes';
    });
    const knowledgeNote = page.locator('.knowledge-row__open').filter({ hasText: 'Alpha' }).first();
    await expect(knowledgeNote).toBeVisible();
    await expect(knowledgeNote.locator('.knowledge-row__meta')).toContainText('Apple Notes');
    for (const { account_key } of noteAccountKeys) await expect(knowledgeNote).not.toContainText(account_key);
    await knowledgeNote.click();
    const knowledgeDetail = page.getByTestId('knowledge-detail');
    await expect(knowledgeDetail).toBeVisible();
    await expect(knowledgeDetail).toContainText('Apple Notes');
    await expect(knowledgeDetail).not.toContainText(/Folder ID|Parent folder ID|Native note ID|Stored ID/);
    for (const { account_key } of noteAccountKeys) await expect(knowledgeDetail).not.toContainText(account_key);
    await page.getByTestId('knowledge-sources').click();
    const sourcesMenu = page.getByRole('menu');
    await expect(sourcesMenu).toBeVisible();
    for (const { account_key } of noteAccountKeys) await expect(sourcesMenu).not.toContainText(account_key);
    await page.keyboard.press('Escape');
    await openContent(page);
    await page.getByRole('tab', { name: /Apple Notes/ }).click();
    await expect(page.getByText('1 stored items')).toBeVisible();
    await page.getByRole('link').filter({ hasText: 'Alpha' }).first().click();
    await expect(page.locator('.source-document-reader--notes .content-detail__header h1')).toHaveText('Alpha');
    await expect(
      page.locator('.source-document-reader--notes details.content-inspector__metadata'),
    ).not.toHaveAttribute('open');
    await expect(page.locator('.source-document-reader--notes [data-testid="notes-participants"]')).toHaveCount(0);
    await expect(page.getByTestId('content-body')).toHaveAttribute('data-body-status', 'not-downloaded');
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
    ).toEqual(expect.arrayContaining([{ label: 'Folder', value: 'Inbox' }]));
    const imported = new Database(join(dir, 'brief.db'));
    expect(imported.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 2 });
    imported.close();
    await app.close();
    app = undefined;
    app = await launchServices(dir, env);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.inspectionSummaries())
            .filter((s) => s.source === 'apple-notes')
            .reduce((n, s) => n + s.count, 0),
        ),
      )
      .toBe(2);
    chmodSync(sourcePath, 0o000);
    const denied = await page.evaluate(() => window.brief.connectConnector('apple-notes'));
    expect(denied.status).toBe('permission-denied');
    chmodSync(sourcePath, 0o600);
    const retry = await page.evaluate(() => window.brief.connectConnector('apple-notes'));
    expect(retry.status, retry.error).toBe('connected');
    const accounts =
      (await page.evaluate(
        async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'apple-notes')?.retainedAccounts,
      )) ?? [];
    expect(accounts).toHaveLength(2);
    const selected = accounts[0]!;
    await openSettings(page, 'apple');
    const notesAccounts = page.locator('[data-testid^="retained-account-apple-notes-"]');
    await expect(notesAccounts).toHaveCount(2);
    await page
      .getByTestId(`retained-account-apple-notes-${selected.id}`)
      .getByRole('button', { name: 'Disconnect' })
      .click();
    await expect(page.getByRole('dialog')).toContainText(selected.label);
    await page.getByTestId('confirm-disconnect').click();
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.listConnectorStatus())
            .find((s) => s.id === 'apple-notes')
            ?.retainedAccounts?.map((a) => a.enabled),
        ),
      )
      .toEqual([false, true]);
    const selectedDeleted = await page.evaluate(
      (id) => window.brief.deleteSourceData('apple-notes', { accountId: id }),
      selected.id,
    );
    expect(selectedDeleted.status).toBe('connected');
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.inspectionSummaries())
            .filter((s) => s.source === 'apple-notes')
            .reduce((n, s) => n + s.count, 0),
        ),
      )
      .toBe(1);
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('apple-notes', { retention: 'keep' }),
    );
    expect(disconnected.status, disconnected.error).toBe('not-connected');
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.inspectionSummaries())
            .filter((s) => s.source === 'apple-notes')
            .reduce((n, s) => n + s.count, 0),
        ),
      )
      .toBe(1);
    const deleted = await page.evaluate(() => window.brief.deleteSourceData('apple-notes'));
    expect(deleted.status, deleted.error).toBe('not-connected');
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.inspectionSummaries())
            .filter((s) => s.source === 'apple-notes')
            .reduce((n, s) => n + s.count, 0),
        ),
      )
      .toBe(0);
    await app.close();
    app = undefined;
    app = await launchServices(dir, env);
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect(
      (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'apple-notes'),
    ).toMatchObject({ count: 0, enabled: false });
  } finally {
    try {
      chmodSync(sourcePath, 0o600);
    } catch {
      /* absent fixture */
    }
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Native Apple acquisition is macOS-only; retained readers and pure source contracts stay covered on Windows.
test.skip(process.platform !== 'darwin', 'Apple-only acquisition integration requires macOS');

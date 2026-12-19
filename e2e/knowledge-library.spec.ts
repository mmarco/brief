/**
 * Knowledge uses an owned Gmail mailbox, an owned Obsidian vault, and an owned file copy. Gmail goes through the
 * browser session and the fixture Gmail web app (add-browser-session-sources task 17.1): the reference mail is in the
 * fixture Gmail before the Google sign-in.
 */
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { cpSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, referenceGmailMessages } from './helpers/gmailFixtureMail';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { settledInboxFixtures } from './helpers/inbox';

const go = (page: Page, hash: string) =>
  page.evaluate((target) => {
    location.hash = target;
  }, hash);

test('Knowledge combines source notes and files, keeps source detail read only, and owns added copies', async () => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const dir = owned.root;
  const profile = owned.profileDir;
  const vault = join(dir, 'Fixture Vault');
  const original = join(dir, 'picked-original.txt');
  cpSync(join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault'), vault, { recursive: true });
  writeFileSync(original, 'Knowledge owns these fixture bytes.\n');
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_OBSIDIAN_FIXTURE: vault,
  };
  /** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
  const launch = async () =>
    process.platform === 'win32'
      ? launchServices(profile, env)
      : electron.launch({
          args: ['.', `--user-data-dir=${profile}`],
          env: { ...process.env, ...env },
          timeout: 30_000,
        });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch();
    const launched = app;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectGoogleFixture(launched, page, profile, undefined, {
      beforeSignIn: () => addGmailMessages(launched, referenceGmailMessages()),
    });
    await settledInboxFixtures(page, ['gmail']);
    expect((await page.evaluate(() => window.brief.connectConnector('obsidian'))).status).toBe('connected');
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((x) => x.source === 'obsidian')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBe(9);
    await go(page, '#/settings');
    await page.getByText('Automatic downloads', { exact: true }).first().click();
    const reset = page.getByRole('button', { name: 'Reset to defaults' });
    const slack = page.getByLabel('Slack automatic downloads');
    await slack.selectOption('manual');
    await expect(reset).toBeEnabled();
    await expect(slack).toHaveValue('manual');
    await expect(page.getByLabel('Gmail automatic downloads')).toHaveValue('25');
    await reset.click();
    await expect(slack).toHaveValue('25');
    await expect(reset).toBeEnabled();
    await go(page, '#/knowledge');
    await expect(page.getByTestId('knowledge-page')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add files' })).toBeVisible();
    await expect(page.locator('.knowledge-row__open').filter({ hasText: 'Launch Plan' })).toBeVisible();
    await expect(page.locator('.knowledge-row__open').filter({ hasText: 'offsite-agenda.pdf' })).toBeVisible();

    for (const name of ['Table', 'Gallery', 'Conversations', 'Inbox']) {
      const layout = page.getByRole('button', { name: name + ' view', exact: true });
      await layout.click();
      await expect(layout).toHaveAttribute('aria-pressed', 'true');
      if (name === 'Table') {
        await page.locator('.knowledge-row__open').filter({ hasText: 'offsite-agenda.pdf' }).click();
        await expect(page.getByRole('complementary', { name: 'Source message' })).toBeVisible();
        await page.getByRole('button', { name: 'Hide message' }).click();
      }
      if (name === 'Gallery') {
        await page.getByRole('button', { name: 'Show message' }).click();
        await expect(page.getByRole('complementary', { name: 'Source message' })).toBeVisible();
        await expect(page.locator('.knowledge-row--selected')).toContainText('offsite-agenda.pdf');
      }
      if (name === 'Conversations') {
        await expect(page.locator('.knowledge-group-title').first()).toBeVisible();
        await expect(page.locator('.knowledge-group .knowledge-row__open').first()).toBeVisible();
      } else await expect(page.locator('.knowledge-row__open').filter({ hasText: 'offsite-agenda.pdf' })).toBeVisible();
    }
    await page.getByTestId('knowledge-view').click();
    await page.getByRole('menuitemradio', { name: 'Notes' }).click();
    await expect(page.locator('.knowledge-row__open').filter({ hasText: 'Launch Plan' })).toBeVisible();
    await expect(page.locator('.knowledge-row__open').filter({ hasText: 'offsite-agenda.pdf' })).toHaveCount(0);
    await page.locator('.knowledge-row__open').filter({ hasText: 'Launch Plan' }).click();
    await expect(page.getByTestId('knowledge-detail')).toBeVisible();
    await expect(page.getByTestId('knowledge-detail')).toContainText('Launch Plan');
    await expect(
      page.getByTestId('knowledge-detail').getByRole('button', { name: /Edit note|Save changes/ }),
    ).toHaveCount(0);
    await page.getByTestId('inbox-close-reader').click();
    await go(page, '#/knowledge?q=Large%20note');
    await page.locator('.knowledge-row__open').filter({ hasText: 'Large note' }).click();
    const noteScroll = () =>
      page.getByTestId('knowledge-detail').evaluate((detail) => {
        const pane = detail.querySelector<HTMLElement>('.brief-inbox__reader-pane');
        const body = detail.querySelector<HTMLElement>('.content-inspector');
        if (!pane || !body || pane.clientHeight < 300) return false;
        body.scrollTop = 100;
        return body.scrollHeight > body.clientHeight && body.scrollTop > 0;
      });
    // The note's body arrives after the click: wait until it is drawn.
    await expect.poll(noteScroll, { timeout: 10_000 }).toBe(true);
    await go(page, '#/knowledge');

    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, original);
    await page.getByRole('button', { name: 'Add files' }).click();
    await expect
      .poll(() =>
        page.evaluate(async () =>
          (await window.brief.listKnowledge({ view: 'files', sort: 'recent' })).rows.some(
            (row) => row.title === 'picked-original.txt',
          ),
        ),
      )
      .toBe(true);
    await page.getByTestId('knowledge-view').click();
    await page.getByRole('menuitemradio', { name: 'Files' }).click();
    await expect(page.locator('.knowledge-row__open').filter({ hasText: 'picked-original.txt' })).toBeVisible({
      timeout: 30_000,
    });
    unlinkSync(original);
    await page.locator('.knowledge-row__open').filter({ hasText: 'picked-original.txt' }).click();
    await expect(page.getByTestId('knowledge-detail')).toContainText('Added to Brief');
    // The detail is settled (the owned copy is ready) before its menu opens.
    await expect(page.getByTestId('knowledge-detail')).toContainText(
      'An embedded preview is unavailable for this file type.',
    );
    await page.getByRole('button', { name: 'File actions' }).click();
    await expect(page.getByRole('menuitem', { name: /Reveal in Finder|Show in File Explorer/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Save a copy' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open PDF' })).toHaveCount(0);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

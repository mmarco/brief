/**
 * A selected Knowledge file can open its exact source without replaying acquisition. Gmail goes through the browser
 * session and the fixture Gmail web app (add-browser-session-sources task 17.1): the reference mail is in the fixture
 * Gmail before the Google sign-in.
 */
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, referenceGmailMessages, fixtureFile } from './helpers/gmailFixtureMail';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { settledInboxFixtures } from './helpers/inbox';

const go = (page: Page, hash: string) =>
  page.evaluate((target) => {
    location.hash = target;
  }, hash);

test('Knowledge opens an older attachment message and preserves the read choice', async () => {
  test.setTimeout(150_000);
  const owned = createTestProfile();
  const dir = owned.profileDir;
  const env = { BRIEF_GMAIL_FIXTURE: '1' };
  /** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
  const launch = async () =>
    process.platform === 'win32'
      ? launchServices(dir, env)
      : electron.launch({ args: ['.', `--user-data-dir=${dir}`], env: { ...process.env, ...env }, timeout: 30_000 });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  const choices = (recordId: string) => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare('SELECT read,choice_revision FROM record_read_state WHERE record_id=?').get(recordId) ?? null;
    } finally {
      db.close();
    }
  };
  const transferState = (attachmentId: string, next?: 'cancelled' | 'pending'): string => {
    const db = new Database(join(dir, 'brief.db'), { readonly: !next });
    try {
      if (next)
        db.transaction(() => {
          if (next === 'pending')
            db.prepare('UPDATE gmail_attachments SET declared_size=NULL WHERE id=?').run(attachmentId);
          db.prepare('UPDATE gmail_attachment_downloads SET state=?,requested_at=NULL WHERE attachment_id=?').run(
            next,
            attachmentId,
          );
        })();
      return db
        .prepare('SELECT state FROM gmail_attachment_downloads WHERE attachment_id=?')
        .pluck()
        .get(attachmentId) as string;
    } finally {
      db.close();
    }
  };
  try {
    app = await launch();
    const launched = app;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectGoogleFixture(launched, page, dir, undefined, {
      beforeSignIn: () =>
        addGmailMessages(
          launched,
          referenceGmailMessages().map((mail) =>
            mail.files?.some((f) => f.filename === 'q3-pricing.xlsx')
              ? { ...mail, files: [...mail.files, fixtureFile('pricing-notes.txt', 'text/plain', 'Review')] }
              : mail,
          ),
        ),
    });
    await settledInboxFixtures(page, ['gmail']);
    await go(page, '#/knowledge');
    await expect(page.getByTestId('knowledge-page')).toBeVisible();
    const attachments = await page.evaluate(
      async () => (await window.brief.listKnowledge({ view: 'attachments', sort: 'recent' })).rows,
    );
    const item = attachments.find((row) => row.title === 'q3-pricing.xlsx');
    const sibling = attachments.find((row) => row.title === 'offsite-agenda.pdf');
    expect(item?.key.kind).toBe('attachment');
    expect(sibling?.key.kind).toBe('attachment');
    if (item?.key.kind !== 'attachment' || sibling?.key.kind !== 'attachment')
      throw Error('Expected both fixture attachments');
    const { attachmentId } = item.key;
    transferState(attachmentId, 'pending');
    transferState(sibling.key.attachmentId, 'cancelled');
    const before = choices(item.key.recordId);
    const group = page.getByRole('button', { name: /Q3 pricing review.*2 files/i });
    await expect(group).toHaveAttribute('aria-expanded', 'false');
    await group.press('Enter');
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    const row = page.locator('.knowledge-row__open').filter({ hasText: 'q3-pricing.xlsx' });
    await expect(row).toBeVisible();
    const sourceIcon = row.locator('..').locator('.attachment-source-icon');
    await sourceIcon.hover();
    await expect(page.getByRole('tooltip')).toContainText('Gmail');
    await sourceIcon.focus();
    await expect(page.getByRole('tooltip')).toContainText('Gmail');
    await row.click();
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    const context = page.getByRole('complementary', { name: 'Source message' });
    await expect(context.getByTestId('inbox-email-history')).toContainText('q3-pricing.xlsx');
    await group.click();
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Table view' }).click();
    await page.getByRole('button', { name: 'Inbox view' }).click();
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(context.getByTestId('inbox-email-history')).toContainText('q3-pricing.xlsx');
    expect(choices(item.key.recordId)).toEqual(before);
    expect(transferState(item.key.attachmentId)).toBe('pending');
    await page.getByTestId('knowledge-detail').getByRole('button', { name: 'Download', exact: true }).click();
    await expect
      .poll(() => transferState(attachmentId), { timeout: 30_000 })
      .toMatch(/^(pending|downloading|downloaded)$/);
    expect(transferState(sibling.key.attachmentId)).toBe('cancelled');
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await expect(page.getByTestId('knowledge-detail')).toContainText('Q3 pricing review');
    await page.getByRole('button', { name: 'Open source message' }).click();
    await expect(page.getByTestId('inbox-conversation-reader')).toBeVisible();
    await expect(page.getByTestId('inbox-email-history')).toContainText('q3-pricing.xlsx');
    await expect(page.locator(`[data-attachment-id="${item.key.attachmentId}"]`)).toBeVisible();
    await expect(page.locator(`[data-attachment-id="${item.key.attachmentId}"]`)).toBeInViewport();
    expect(choices(item.key.recordId)).toEqual(before);
    await expect.poll(() => transferState(attachmentId), { timeout: 30_000 }).toBe('downloaded');
    await expect(
      page.locator(`[data-attachment-id="${item.key.attachmentId}"]`).getByRole('button', { name: 'File actions' }),
    ).toBeVisible();
    transferState(item.key.attachmentId, 'cancelled');
    const navigation = page.getByTestId('navigation-history');
    await navigation.getByRole('button', { name: /^Back/ }).click();
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await navigation.getByRole('button', { name: /^Forward/ }).click();
    await expect(page.getByRole('button', { name: 'Back to file' })).toBeVisible();
    expect(transferState(item.key.attachmentId)).toBe('cancelled');
    expect(transferState(sibling.key.attachmentId)).toBe('cancelled');
    await page.getByRole('button', { name: 'Back to file' }).click();
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Close reader' }).click();
    await expect(row).toBeVisible();
    await page.setViewportSize({ width: 720, height: 800 });
    await row.click();
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Close reader' }).click();
    await expect(row).toBeVisible();
    expect(choices(item.key.recordId)).toEqual(before);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

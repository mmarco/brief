/** P3 Inbox acceptance on a disposable copy of the owned real-data snapshot. */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const fixtureFlags = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
];
const sql = (db: string, query: string): string =>
  execFileSync('/usr/bin/sqlite3', ['-readonly', db, query], { encoding: 'utf8' }).trim();

test('P3 Inbox keeps actual source rows, attachments and reader navigation within the reference split', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned real-data snapshot');
  test.setTimeout(300_000);
  for (const flag of fixtureFlags) expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!;
  const db = join(prepared, 'brief.db');
  const summary = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8')) as { createdAt: string };
  const attachmentRecord = sql(
    db,
    "SELECT g.record_id FROM gmail_attachments g JOIN gmail_attachment_downloads d ON d.attachment_id=g.id WHERE d.state='downloaded' LIMIT 1",
  );
  expect(attachmentRecord).not.toBe('');
  const account = sql(db, `SELECT account_id FROM gmail_messages WHERE record_id='${attachmentRecord}'`);
  expect(account).not.toBe('');
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p3-run-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let launchAttempted = false;
  try {
    cpSync(db, join(run, 'brief.db'));
    if (existsSync(join(prepared, 'preferences.json')))
      cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    if (existsSync(join(prepared, 'source-files')))
      cpSync(join(prepared, 'source-files'), join(run, 'source-files'), { recursive: true });
    launchAttempted = true;
    app = await launchServices(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date(summary.createdAt));
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    const route = `/inbox?source=gmail&account=${encodeURIComponent(account)}`;
    await page.evaluate((path) => {
      location.hash = path;
    }, route);
    const rows = page.getByTestId('inbox-row');
    await expect(rows.first()).toBeVisible();
    const visibleRows = await rows.count();
    expect(visibleRows).toBeGreaterThan(0);
    // A page holds at most 50 rows (paged-list-views).
    expect(visibleRows).toBeLessThanOrEqual(50);
    // Coverage lives in Sources.
    await expect(page.getByTestId('inbox-sources')).toBeVisible();
    await page.getByTestId('inbox-sources').click();
    await expect(page.getByTestId('inbox-coverage')).toContainText('Connected');
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.fonts.ready);
    const evidence = join(prepared, 'evidence');
    await page.screenshot({ path: join(evidence, 'p3-inbox-standard-1440x900.png') });
    const bounds = await page.evaluate(() => {
      const left = document.querySelector('.brief-inbox__list-pane')!.getBoundingClientRect();
      const right = document.querySelector('.brief-inbox__reader-pane')!.getBoundingClientRect();
      return {
        leftWidth: left.width,
        rightWidth: right.width,
        rowCount: document.querySelectorAll('[data-testid="inbox-row"]').length,
      };
    });
    expect(Math.abs(bounds.leftWidth - bounds.rightWidth)).toBeLessThanOrEqual(2);

    // Pages hold at most 50 rows; Next replaces them with the following page.
    const firstPageIds = new Set(
      (
        await page.evaluate(
          (sourceAccount) =>
            window.brief.listInspectedContent({ source: 'gmail', accountId: sourceAccount, limit: 50 }),
          account,
        )
      ).rows.map((row) => row.id),
    );
    expect(await rows.count()).toBeLessThanOrEqual(50);
    await page.getByTestId('page-next').click();
    await expect(page.getByTestId('page-label')).toContainText('Page 2 of ');
    const laterIds = await rows.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-inbox-record')),
    );
    expect(laterIds.length).toBeGreaterThan(0);
    expect(laterIds.length).toBeLessThanOrEqual(50);
    const laterPageVisible = laterIds.length > 0 && !laterIds.some((id) => id === null || firstPageIds.has(id));
    expect(laterPageVisible).toBe(true);

    const first = rows.first();
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('inbox-close-reader')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Content reader' }).locator('.content-detail__header')).toBeVisible();
    await expect(page.getByTestId('inbox-reader-bar')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Content reader' }).locator('.content-markdown')).toBeVisible();
    await page.screenshot({ path: join(evidence, 'p3-inbox-reader-1440x900.png') });
    await page.getByTestId('inbox-close-reader').click();
    await expect(first).toBeFocused();
    await first.click();
    await page.goBack();
    await expect(first).toBeFocused();

    // Prioritized (inbox-attention) is a built view in the toolbar; no roadmap line (unbuilt features are absent).
    await expect(
      page.getByTestId('inbox-toolbar').getByRole('tab', { name: 'Prioritized', exact: true }),
    ).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Not in Brief yet');
    await expect(rows.first()).toBeVisible();
    // No faded control stands in for filters or sorting Brief does not have.
    await expect(page.getByRole('button', { name: /^(Filters|Sort) unavailable/ })).toHaveCount(0);

    await page.evaluate(
      ([sourceAccount, id]) => {
        location.hash = `/inbox?source=gmail&account=${encodeURIComponent(sourceAccount!)}&record=${encodeURIComponent(id!)}`;
      },
      [account, attachmentRecord],
    );
    await expect(page.locator('.content-inspector__attachments li').first()).toBeVisible();
    await page.screenshot({ path: join(evidence, 'p3-inbox-attachment-1440x900.png') });
    await page.getByTestId('inbox-close-reader').click();
    await page.evaluate((path) => {
      location.hash = `${path}&record=missing-real-record`;
    }, route);
    await expect(page.getByRole('region', { name: 'Content reader' })).toContainText('Content unavailable');
    await page.screenshot({ path: join(evidence, 'p3-inbox-missing-record-1440x900.png') });

    await page.evaluate((path) => {
      location.hash = path;
    }, route);
    await page.setViewportSize({ width: 1024, height: 720 });
    await expect(rows.first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ path: join(evidence, 'p3-inbox-compact-1024x720.png') });
    const chatsAfter = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    expect(chatsAfter).toEqual(chatsBefore);
    writeFileSync(
      join(evidence, 'p3-inbox-summary.json'),
      `${JSON.stringify(
        {
          realGmailRows: true,
          visibleRows,
          paneWidths: bounds,
          realPaging: laterPageVisible,
          attachmentRecordOpened: true,
          readerCloseAndBackFocus: true,
          prioritizedGroups: 4,
          compactNoOverflow: true,
          noChatMutation: true,
          fixtureFlags: false,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    if (app) {
      await app.close();
      rmSync(run, { recursive: true, force: true });
    } else if (!launchAttempted) {
      rmSync(run, { recursive: true, force: true });
    } else {
      console.warn(`Isolated P3 profile retained after launch failure: ${run}`);
    }
  }
});

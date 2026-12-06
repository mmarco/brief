import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import {
  addRecipient,
  closeEmailFixture,
  composeRegion,
  fillComposeBody,
  navigateMail,
} from './helpers/emailComposeFixture';
import { readonlySqlText } from './helpers/readonlySql';
import { installComposeStatusDiagnostics, reportComposeStatusFailure } from './helpers/emailComposeFixture';

test('Windows Outlook fixture: separate write consent, formatted attachment draft, Undo and explicit recovery after restart', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(180000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined, page: Page | undefined;
  const launch = () =>
    launchServices(profile.profileDir, {
      BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
      BRIEF_BACKFILL_IN_PROCESS: '1',
      BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
    });
  const sql = (query: string) => readonlySqlText(join(profile.profileDir, 'brief.db'), query);
  const note = 'Windows Outlook formatted note';
  try {
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await installComposeStatusDiagnostics(page);
    await page.evaluate(() => window.brief.connectConnector('outlook-mail'));
    await expect
      .poll(
        () =>
          page!.evaluate(
            async () =>
              (await window.brief.inspectionSummaries()).find((item) => item.source === 'outlook-mail')?.phase,
          ),
        { timeout: 30000 },
      )
      .toBe('complete');
    const account = await page.evaluate(async () =>
      (await window.brief.composeAccounts()).find((item) => item.provider === 'outlook-mail')!,
    );
    expect(account).toBeTruthy();
    await navigateMail(page, '/inbox/compose?source=outlook-mail&account=' + encodeURIComponent(account.accountId));
    const grant = page.getByRole('dialog', { name: 'Enable sending' });
    await expect(grant).toBeVisible();
    await expect(grant).toContainText(account.address);
    await grant.getByRole('button', { name: 'Enable sending' }).click();
    await expect(grant).toHaveCount(0);
    let composer = composeRegion(page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'owned-fixture@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('Windows Outlook attachment draft');
    await fillComposeBody(page, note);
    const editor = composer.getByRole('textbox', { name: 'editable markdown' });
    await editor.press('Control+a');
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(note);
    await editor.press('Control+b');
    await expect(editor.locator('strong')).toContainText(note);
    const picked = join(profile.root, 'outlook Ω & notes.txt');
    writeFileSync(picked, 'owned Outlook attachment bytes');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
    }, picked);
    await composer.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(composer.getByRole('list', { name: 'Attachments' })).toContainText('outlook');
    try {
      await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Outlook', {
        timeout: 30000,
      });
    } catch (error) {
      await reportComposeStatusFailure(page, 'outlook-mail');
      console.error(
        '[owned-outlook-requests] ' +
          JSON.stringify(
            await app.evaluate(() =>
              (
                globalThis as typeof globalThis & { __briefOutlookFixture: { calls(): string[] } }
              ).__briefOutlookFixture.calls(),
            ),
          ),
      );
      throw error;
    }
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await composer.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForTimeout(6000);
    expect(sql("SELECT count(*) FROM email_compose_attempts WHERE state='sent-confirmed'")).toBe('0');
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(composer).toHaveCount(0);
    await closeEmailFixture({ app, page });
    app = undefined;
    page = undefined;
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await installComposeStatusDiagnostics(page);
    await navigateMail(page, '/inbox/drafts');
    const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: note });
    await expect(row).toHaveCount(1, { timeout: 30000 });
    await row.click();
    composer = composeRegion(page, 'Edit draft');
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(note);
    await expect(composer.getByRole('list', { name: 'Attachments' })).toContainText('outlook');
    // The existing Outlook fixture is process-local: restart deliberately loses its remote draft.
    // Brief must preserve private bytes and require an explicit separate draft, with no automatic send.
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(
      composer.getByRole('alert').filter({ hasText: 'This draft is no longer at the provider.' }),
    ).toContainText('This draft is no longer at the provider.', { timeout: 15000 });
    expect(sql("SELECT count(*) FROM email_compose_attempts WHERE state='sent-confirmed'")).toBe('0');
    await composer.getByRole('button', { name: 'Keep as separate draft', exact: true }).click();
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Outlook', {
      timeout: 30000,
    });
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    await expect(composer.getByRole('button', { name: 'Check again', exact: true })).toBeVisible({ timeout: 15000 });
    const sendCalls = () =>
      app!.evaluate(
        () =>
          (globalThis as typeof globalThis & { __briefOutlookFixture: { calls(): string[] } }).__briefOutlookFixture
            .calls()
            .filter((call) => /^POST .*\/send$/.test(call)).length,
      );
    expect(await sendCalls()).toBe(1);
    await composer.getByRole('button', { name: 'Check again', exact: true }).click();
    expect(await sendCalls()).toBe(1);
    try {
      await expect(composer).toHaveCount(0, { timeout: 30000 });
    } catch (error) {
      await reportComposeStatusFailure(page, 'outlook-mail');
      console.error('[owned-attempt-states] ' + sql('SELECT group_concat(state) FROM email_compose_attempts'));
      throw error;
    }
    await expect
      .poll(() => sql("SELECT count(*) FROM email_compose_attempts WHERE state='sent-confirmed'"), { timeout: 30000 })
      .toBe('1');
    await navigateMail(page, '/inbox/sent');
    await expect(page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: note })).toHaveCount(
      1,
      { timeout: 30000 },
    );
  } finally {
    if (app && page) await closeEmailFixture({ app, page });
    else await app?.close();
    profile.cleanup();
  }
});

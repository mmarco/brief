/**
 * Windows Gmail compose acceptance. Gmail goes through the browser session and the fixture Gmail web app
 * (add-browser-session-sources task 17.1): the user signs in to Google in the visible window, and
 * `BRIEF_GMAIL_FIXTURE_STATE` keeps the fixture Gmail in the profile's state file, where the spec reads its drafts and
 * its Sent messages. A new start has no signed-in fixture session: the user reconnects before the send.
 */
import { readonlySqlText } from './helpers/readonlySql';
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
  gmailFixtureState,
  gmailFixtureStateEnv,
  navigateMail,
} from './helpers/emailComposeFixture';
import { connectGoogleFixture, reconnectGoogleFixture } from './helpers/googleBrowserFixture';
test('Windows Gmail fixture: formatted attachment draft, restart and one explicit send', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(180000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined, page: Page | undefined;
  const launch = () =>
    launchServices(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      ...gmailFixtureStateEnv(profile.profileDir),
    });
  const boxes = () => Object.values(gmailFixtureState(profile.profileDir).mailboxes);
  const drafts = () =>
    boxes().flatMap((box) => box.drafts.map((draft) => ({ draftId: draft.draftId, body: draft.text })));
  const sentCount = () =>
    boxes().reduce((n, box) => n + box.messages.filter((m) => m.labelIds.includes('SENT')).length, 0);
  const note = 'Windows native formatted note';
  try {
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectGoogleFixture(app, page, profile.profileDir);
    await expect
      .poll(
        () =>
          page!.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((item) => item.source === 'gmail')?.phase,
          ),
        { timeout: 30000 },
      )
      .toBe('complete');
    const account = await page.evaluate(
      async () => (await window.brief.inspectionSummaries()).find((item) => item.source === 'gmail')!.accountId!,
    );
    await navigateMail(page, '/inbox/compose?source=gmail&account=' + encodeURIComponent(account));
    let composer = composeRegion(page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'owned-fixture@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('Windows native attachment draft');
    await fillComposeBody(page, note);
    const editor = composer.getByRole('textbox', { name: 'editable markdown' });
    await editor.press('Control+a');
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(note);
    await editor.press('Control+b');
    await expect(editor.locator('strong')).toContainText(note);
    const picked = join(profile.root, 'windows Ω & notes.txt');
    writeFileSync(picked, 'owned Windows attachment bytes');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
    }, picked);
    await composer.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(composer.getByRole('list', { name: 'Attachments' })).toContainText('windows');
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved in Brief', {
      timeout: 30000,
    });
    expect(drafts().filter((draft) => draft.body.includes(note))).toHaveLength(0);
    const beforeSend = sentCount();
    expect(sentCount()).toBe(beforeSend);
    expect(drafts().filter((draft) => draft.body.includes(note))).toHaveLength(0);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(composer).toHaveCount(0);
    await closeEmailFixture({ app, page });
    app = undefined;
    page = undefined;
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await reconnectGoogleFixture(app, page, profile.profileDir);
    await navigateMail(page, '/inbox/drafts');
    const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: note });
    await expect(row).toHaveCount(1, { timeout: 30000 });
    await row.click();
    composer = composeRegion(page, 'Edit draft');
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(note);
    await expect(composer.getByRole('list', { name: 'Attachments' })).toContainText('windows');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    try {
      await expect(composer).toHaveCount(0, { timeout: 45000 });
    } catch (error) {
      const status = await composer.locator('.mail-composer__status [role="status"]').allTextContents();
      const attempts = readonlySqlText(
        join(profile.profileDir, 'brief.db'),
        "SELECT group_concat(state||':'||coalesce(json_extract(outcome_json,'$.code'),'')) FROM email_compose_attempts",
      );
      console.error('[compose-send-diagnostic]', { status, attempts });
      throw error;
    }
    await expect
      .poll(
        () =>
          readonlySqlText(
            join(profile.profileDir, 'brief.db'),
            "SELECT count(*) FROM email_compose_attempts WHERE state='sent-confirmed'",
          ),
        { timeout: 30000 },
      )
      .toBe('1');
    expect(drafts().filter((draft) => draft.body.includes(note))).toHaveLength(0);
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

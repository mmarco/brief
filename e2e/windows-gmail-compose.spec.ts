import { readonlySqlText } from './helpers/readonlySql';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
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

type FixtureState = {
  mailboxes: Record<
    string,
    {
      drafts: Array<{ draftId: string; body: string }>;
      messages: Array<{ id: string }>;
    }
  >;
};
test('Windows Gmail fixture: formatted attachment draft, Undo, restart and one explicit send', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(180000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined, page: Page | undefined;
  const launch = () =>
    launchServices(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
    });
  const state = (): FixtureState | undefined => {
    try {
      return JSON.parse(readFileSync(join(profile.profileDir, 'gog-home/gmail-fixture-drafts.json'), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  };
  const drafts = () => Object.values(state()?.mailboxes ?? {}).flatMap((box) => box.drafts);
  const sentCount = () => Object.values(state()?.mailboxes ?? {}).reduce((n, box) => n + box.messages.length, 0);
  const note = 'Windows native formatted note';
  try {
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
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
    await expect.poll(() => drafts().filter((draft) => draft.body.includes(note)).length, { timeout: 30000 }).toBe(1);
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Gmail', {
      timeout: 30000,
    });
    const heldId = drafts().find((draft) => draft.body.includes(note))!.draftId,
      beforeSend = sentCount();
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await composer.getByRole('button', { name: 'Undo', exact: true }).click();
    await page.waitForTimeout(6000);
    expect(sentCount()).toBe(beforeSend);
    expect(drafts().find((draft) => draft.body.includes(note))!.draftId).toBe(heldId);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(composer).toHaveCount(0);
    await closeEmailFixture({ app, page });
    app = undefined;
    page = undefined;
    app = await launch();
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await navigateMail(page, '/inbox/drafts');
    const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: note });
    await expect(row).toHaveCount(1, { timeout: 30000 });
    await row.click();
    composer = composeRegion(page, 'Edit draft');
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(note);
    await expect(composer.getByRole('list', { name: 'Attachments' })).toContainText('windows');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    await expect(composer).toHaveCount(0, { timeout: 30000 });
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
    expect(drafts().some((draft) => draft.draftId === heldId)).toBe(false);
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

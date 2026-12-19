import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  addRecipient,
  closeEmailFixture,
  composeRegion,
  fillComposeBody,
  fixtureProfile,
  gmailFixtureSendCalls,
  launchEmailFixture,
  navigateMail,
  recipientAddresses,
  recipientInput,
  removeFixtureProfile,
} from './helpers/emailComposeFixture';
import { captureFoundationControls } from './helpers/foundationCapture';
import { createTestProfile, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';
import { readonlyRows } from './helpers/readonlySql';
import { holdRequest } from './helpers/heldRequest';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { SLACK_ACME, signInSlackFixture, slackFixture } from './helpers/slackBrowserFixture';
import {
  FAMILY,
  connectWhatsappFixture,
  count,
  openConversation as openWhatsappConversation,
  whatsappFixture,
} from './helpers/whatsappSending';

/** The footer's action icons of a chat composer, by accessible name, in order. */
const actionIcons = (composer: Locator): Promise<string[]> =>
  composer
    .locator('.composer-actions button')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? ''));

/** Opens the composer's emoji picker, searches and chooses one emoji (add-emoji-reactions-and-picker). */
async function chooseEmoji(page: Page, composer: Locator, query: string, name: string): Promise<void> {
  await composer.getByRole('button', { name: 'Emoji', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search emoji', exact: true });
  await expect(search).toBeFocused();
  await search.fill(query);
  await page.locator('.emoji-picker').getByRole('button', { name, exact: true }).click();
  await expect(page.locator('.emoji-picker')).toHaveCount(0);
}

/** The day the Messages fixture treats as now. */
const IMESSAGE_ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);

/** Sends the Messages fixture helper recorded. */
function imessageSends(path: string): unknown[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { sends: unknown[] }).sends : [];
}

test('mail recipient Remove retains To/Cc/Bcc, pending text, focus and disabled action reasons', async ({}, info) => {
  test.setTimeout(180_000);
  const profile = fixtureProfile('composer-foundations-mail');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | undefined;
  try {
    launched = await launchEmailFixture(profile);
    const { page, app } = launched;
    await connectGoogleFixture(app, page, profile);
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.composeAccounts()).length))
      .toBeGreaterThan(0);
    const account = await page.evaluate(async () =>
      (await window.brief.composeAccounts()).find((row) => row.provider === 'gmail')!,
    );
    await navigateMail(page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    const composer = composeRegion(page);
    await expect(composer).toBeVisible();
    await composer.getByRole('button', { name: 'Cc', exact: true }).click();
    await composer.getByRole('button', { name: 'Bcc', exact: true }).click();
    await fillComposeBody(page, 'Retained mail body');
    for (const [index, label] of (['To', 'Cc', 'Bcc'] as const).entries()) {
      const address = `${label.toLowerCase()}@fixture.example`;
      const pending = `pending-${label.toLowerCase()}@fixture.example`;
      await addRecipient(composer, label, address);
      const field = recipientInput(composer, label);
      await field.fill(pending);
      const remove = composer.getByRole('button', { name: `Remove ${address}`, exact: true });
      if (index === 0) {
        const box = await remove.boundingBox();
        expect([box!.width, box!.height]).toEqual([20, 36]);
        await captureFoundationControls(
          page,
          composer.locator('.recipient-field').first(),
          remove,
          info,
          'consolidate-recipient-composer-pilot',
          'mail-remove',
        );
      }
      // Focus moves through the real browser, so mail commits pending text before the click/keyboard action.
      if (index === 0) await remove.click();
      else {
        await remove.focus();
        await page.keyboard.press(index === 1 ? 'Space' : 'Enter');
      }
      await expect.poll(() => recipientAddresses(composer, label)).toEqual([pending]);
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('');
      await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText('Retained mail body');
    }
    const attach = composer.getByRole('button', { name: 'Attach files', exact: true });
    // Email composers offer no emoji control (composer-controls "Emoji control per source").
    await expect(attach).toBeVisible();
    await expect(composer.getByRole('button', { name: 'Emoji', exact: true })).toHaveCount(0);
    // Hold the existing picker request at an owned test seam. No chooser or attachment operation runs.
    await app.evaluate(({ ipcMain }) => {
      const channel = 'brief:composePickAttachments';
      const original = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers.get(channel)!;
      const state = globalThis as unknown as { foundationPicks: number; foundationReleasePicker: () => void };
      state.foundationPicks = 0;
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      state.foundationReleasePicker = () => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original as Parameters<typeof ipcMain.handle>[1]);
        release();
      };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async () => {
        state.foundationPicks++;
        await gate;
        throw new Error('fixture-picker-cancelled');
      });
    });
    await attach.click();
    try {
      await expect(attach).toHaveAttribute('aria-disabled', 'true');
      await expect(attach).toHaveAttribute('aria-description', 'Wait for the current action to finish.');
      expect(await attach.evaluate((button: HTMLButtonElement) => button.disabled)).toBe(false);
      await attach.focus();
      await page.keyboard.press('Space');
      await page.keyboard.press('Enter');
      expect(await app.evaluate(() => (globalThis as unknown as { foundationPicks: number }).foundationPicks)).toBe(1);
      await captureFoundationControls(
        page,
        composer.locator('.mail-composer__footer'),
        attach,
        info,
        'consolidate-recipient-composer-pilot',
        'mail-busy-actions',
      );
    } finally {
      await app.evaluate(() =>
        (globalThis as unknown as { foundationReleasePicker: () => void }).foundationReleasePicker(),
      );
    }
    await expect(attach).not.toHaveAttribute('aria-disabled', 'true');
    expect(gmailFixtureSendCalls(profile)).toBe(0);
    await expect
      .poll(() =>
        readonlyRows<{ fields: string }>(
          join(profile, 'brief.db'),
          "SELECT fields_json fields FROM email_compose_drafts WHERE state='active'",
        )
          .map((row) => JSON.parse(row.fields) as { to: string; cc: string; bcc: string })
          .some(
            (fields) =>
              fields.to === 'pending-to@fixture.example' &&
              fields.cc === 'pending-cc@fixture.example' &&
              fields.bcc === 'pending-bcc@fixture.example',
          ),
      )
      .toBe(true);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

test('Slack recipient Remove and shared formatting retain input, selection, preview and local drafts', async ({}, info) => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const app = await launchSlackFixtureForTest({
    profileDir: owned.profileDir,
    fixtureEnv: {
      ...process.env,
      ANTHROPIC_API_KEY: '',
      LLMAPI_API_KEY: '',
      BRIEF_SLACK_FIXTURE: '1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openSettings(page, 'slack');
    // Add opens the visible sign-in window; the user signs in to the fixture workspace Acme. The picker opens; Save.
    await signInSlackFixture(app as ElectronApplication, owned.profileDir, SLACK_ACME, () =>
      page.getByTestId('add-slack-workspace').click(),
    );
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.inspectionSummaries())
              .filter((row) => row.source === 'slack' && row.accountId)
              .some((row) => row.phase === 'complete'),
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    await navigateMail(page, '/chat/new');
    const input = page.getByRole('combobox', { name: 'Add recipients', exact: true });
    // Ana (Ana Costa, U0002) is a member of the fixture workspace Acme.
    await input.fill('ana');
    const option = page.getByRole('option').filter({ hasText: /^Ana/ }).first();
    await expect(option).toBeVisible();
    await input.press('ArrowDown');
    await input.press('Enter');
    const chip = page.locator('.chat-recipient-chip');
    await expect(chip).toHaveCount(1);
    const stagedUrl = page.url();
    await page.getByRole('link', { name: 'New message', exact: true }).click();
    const leave = page.getByRole('alertdialog');
    await expect(leave).toContainText('Your last changes are not saved');
    await leave.getByRole('button', { name: 'Keep editing' }).click();
    expect(page.url()).toBe(stagedUrl);
    await expect(chip).toHaveCount(1);
    const remove = chip.getByRole('button');
    const hoverColor = await remove.evaluate((button) => {
      const sample = document.createElement('span');
      // IconButton size="inline" uses the shared Ghost hover (settle-button-variants).
      sample.style.color = 'var(--brief-action-hover)';
      button.append(sample);
      const color = getComputedStyle(sample).color;
      sample.remove();
      return color;
    });
    await input.fill('pending handle');
    await captureFoundationControls(
      page,
      page.locator('.chat-recipient-chips'),
      remove,
      info,
      'consolidate-recipient-composer-pilot',
      'chat-remove',
    );
    await remove.hover();
    await expect.poll(() => remove.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(hoverColor);
    await remove.focus();
    await page.keyboard.press('Space');
    await expect(chip).toHaveCount(0);
    await expect(input).toHaveValue('pending handle');
    await expect(input).toBeFocused();
    await input.fill('ana');
    await expect(option).toBeVisible();
    await option.click();
    await remove.click();
    await expect(input).toBeFocused();
    await input.fill('ana');
    await expect(option).toBeVisible();
    await option.click();
    const matching = await holdRequest(app, 'brief:matchChatRecipients');
    await page.getByRole('button', { name: /Open conversation|Start local draft/, exact: true }).click();
    try {
      await expect(remove).toBeDisabled();
      await remove.evaluate((button: HTMLButtonElement) => button.click());
      await expect(chip).toHaveCount(1);
      await remove.hover({ force: true });
      // A disabled Ghost shows no fill, also under the pointer.
      await expect
        .poll(() => remove.evaluate((button) => getComputedStyle(button).backgroundColor))
        .toBe('rgba(0, 0, 0, 0)');
      await expect(input).toBeDisabled();
      await info.attach('disabled-chat-recipient', { body: await page.screenshot(), contentType: 'image/png' });
    } finally {
      await matching.release();
    }
    const composer = page.getByRole('region', { name: 'Message draft', exact: true });
    const body = composer.getByRole('textbox', { name: 'Message', exact: true });
    await composer.getByRole('button', { name: 'Bold', exact: true }).click();
    await expect.soft(body).toHaveText('', { timeout: 500 });
    await page.keyboard.type('hello');
    await expect.soft(body.locator('strong')).toHaveText('hello', { timeout: 500 });
    await body.fill('');
    await body.fill('hello world');
    await body.evaluate((field) => {
      const text = field.firstChild!.firstChild!;
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 5);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    await composer.getByRole('button', { name: 'Bold', exact: true }).click();
    await expect(body).toHaveText('hello world');
    await expect(composer.locator('textarea')).toHaveValue('*hello* world');
    await expect(body).toBeFocused();
    const preview = composer.getByRole('button', { name: 'Preview', exact: true });
    await preview.focus();
    await page.keyboard.press('Space');
    await expect(preview).toHaveAttribute('aria-pressed', 'true');
    await expect(composer.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    await captureFoundationControls(
      page,
      composer,
      preview,
      info,
      'consolidate-recipient-composer-pilot',
      'slack-toolbar',
    );
    await expect(body).toHaveText('hello world');
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(owned.profileDir, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body === '*hello* world',
        ),
      )
      .toBe(true);
    // The emoji control: first footer icon, inserts at the cursor, returns focus to the field, sends nothing.
    expect(await actionIcons(composer)).toEqual(['Emoji', 'Mention', 'Preview']);
    await body.evaluate((field) => {
      const range = document.createRange();
      range.selectNodeContents(field);
      range.collapse(false);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    await chooseEmoji(page, composer, 'waving', 'waving hand');
    await expect(body).toHaveText('hello world👋');
    await expect(body).toBeFocused();
    expect(
      await body.evaluate((field) => {
        const selection = window.getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(field);
        range.setEnd(selection.anchorNode!, selection.anchorOffset);
        return range.toString().length;
      }),
    ).toBe('hello world👋'.length);
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(owned.profileDir, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body === '*hello* world👋',
        ),
      )
      .toBe(true);
    await expect(composer.getByText(/Send only when ready/)).toHaveCount(0);
    await body.evaluate((field) => {
      const text = field.lastChild!.firstChild!;
      const range = document.createRange();
      range.setStart(text, 1);
      range.setEnd(text, 6);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(range);
    });
    const linkButton = composer.getByRole('button', { name: 'Link', exact: true });
    await linkButton.click();
    const dialog = page.getByRole('dialog', { name: 'Add link' });
    const url = dialog.getByLabel('Link', { exact: true });
    await expect(dialog.getByLabel('Text', { exact: true })).toHaveValue('world');
    await expect(url).toBeFocused();
    await url.fill('javascript:alert(1)');
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(body).toBeFocused();
    await linkButton.click();
    await expect(dialog.getByLabel('Text', { exact: true })).toHaveValue('world');
    await url.fill('https://example.com/guide');
    await page.screenshot({ path: info.outputPath('add-link.png') });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(body.getByRole('link', { name: 'world' })).toHaveAttribute('title', 'https://example.com/guide');
    await expect(body).toBeFocused();
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(owned.profileDir, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body.includes('[world](https://example.com/guide)'),
        ),
      )
      .toBe(true);
    expect(await slackFixture(app as ElectronApplication).posts(SLACK_ACME.team)).toEqual([]);
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('WhatsApp and iMessage composers insert a chosen emoji as draft text and send nothing', async () => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const attachments = join(owned.root, 'Attachments');
  const imessageState = join(owned.root, 'native-history.json');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  // Stock Electron, as the Messages fixture specs launch it: the Messages fixture is a development switch.
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    env: Object.fromEntries(
      Object.entries({
        ...process.env,
        BRIEF_WHATSAPP_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: IMESSAGE_ANCHOR,
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
        IMSG_STUB_SEND_STATE: imessageState,
      }).filter((entry): entry is [string, string] => entry[1] != null),
    ),
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // The fixture user links WhatsApp in the visible window; the fixture WhatsApp Web holds the Family group.
    const whatsappAccount = await connectWhatsappFixture(app, page, profile);
    await expect
      .poll(
        () =>
          count(
            profile,
            'SELECT count(*) n FROM whatsapp_chats WHERE account_id=? AND chat_jid=?',
            whatsappAccount,
            FAMILY,
          ),
        { timeout: 60_000 },
      )
      .toBe(1);
    await openWhatsappConversation(page, whatsappAccount, FAMILY);
    const whatsapp = page.locator('.chat-composer');
    const whatsappBody = whatsapp.getByRole('textbox', { name: 'Message', exact: true });
    expect(await actionIcons(whatsapp)).toEqual(['Attach files', 'Emoji', 'Mention']);
    await whatsappBody.focus();
    await expect.poll(() => actionIcons(whatsapp)).toEqual(['Attach files', 'Emoji', 'Mention']);
    const top = (await whatsappBody.boundingBox())!.y;
    await whatsapp.getByRole('button', { name: 'Italic', exact: true }).click();
    await expect.soft(whatsappBody).toHaveText('', { timeout: 500 });
    await page.keyboard.type('Hi');
    await expect.soft(whatsappBody.locator('em')).toHaveText('Hi', { timeout: 500 });
    await whatsappBody.fill('');
    await whatsappBody.fill('See you');
    expect.soft(await whatsapp.getByText(/Review text length/).count()).toBe(0);
    expect.soft((await whatsappBody.boundingBox())!.y).toBeCloseTo(top, 0);
    await chooseEmoji(page, whatsapp, 'waving', 'waving hand');
    await expect(whatsappBody).toHaveText('See you👋');
    await expect(whatsappBody).toBeFocused();
    await page.getByRole('link', { name: 'New message', exact: true }).click();
    await expect(page.getByTestId('message-compose')).toBeVisible();
    await page
      .getByRole('button', { name: /^Back to / })
      .first()
      .click();
    await expect(whatsappBody).toHaveText('See you👋');
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(profile, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body === 'See you👋',
        ),
      )
      .toBe(true);
    expect(await whatsappFixture(app).sends()).toEqual([]);

    await test.step('Check the native Messages draft', async (step) => {
      step.skip(process.platform !== 'darwin', 'Messages requires macOS');
      expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
      await expect
        .poll(
          () =>
            readonlyRows<{ id: string }>(
              join(profile, 'brief.db'),
              "SELECT id FROM source_accounts WHERE source='imessage'",
            ).length,
        )
        .toBe(1);
      const imessageAccount = readonlyRows<{ id: string }>(
        join(profile, 'brief.db'),
        "SELECT id FROM source_accounts WHERE source='imessage'",
      )[0]!.id;
      await page.evaluate(() => {
        location.hash = '/chat/new';
      });
      await page.getByLabel('Source account').selectOption(imessageAccount);
      await page.getByRole('textbox', { name: 'New Messages address' }).fill('+14155550199');
      await page.getByRole('combobox', { name: 'Messages service' }).selectOption('imessage');
      await page.getByRole('button', { name: 'Continue' }).click();
      const imessage = page.locator('.chat-composer');
      const imessageBody = imessage.getByRole('textbox', { name: 'Message', exact: true });
      await expect(imessageBody).toBeVisible();
      await expect(imessage.getByRole('toolbar')).toHaveCount(0);
      expect(await actionIcons(imessage)).toEqual(['Attach files', 'Emoji']);
      await chooseEmoji(page, imessage, 'grinning face', 'grinning face');
      await expect(imessageBody).toHaveValue('😀');
      await expect(imessageBody).toBeFocused();
      await expect
        .poll(() =>
          readonlyRows<{ body: string }>(
            join(profile, 'brief.db'),
            "SELECT body FROM chat_drafts WHERE source='imessage'",
          ).some((draft) => draft.body === '😀'),
        )
        .toBe(true);
      expect(imessageSends(imessageState)).toHaveLength(0);
    });
    expect(await whatsappFixture(app).sends()).toEqual([]);
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('People source choices and navigation width survive account mode changes', async () => {
  const owned = createTestProfile();
  const app = await electron.launch({ args: ['.', '--user-data-dir=' + owned.profileDir] });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByTestId('people-menu-trigger').click();
    await page.getByRole('button', { name: 'Manage sources' }).click();
    const choice = page.getByRole('menuitemcheckbox', { name: 'Slack' });
    await expect(choice).toBeVisible();
    await expect(choice).toBeInViewport();
    const peopleLayer = await page.getByTestId('people-menu').evaluate((el) => Number(getComputedStyle(el).zIndex));
    expect(await page.getByRole('menu').evaluate((el) => Number(getComputedStyle(el).zIndex))).toBeGreaterThan(
      peopleLayer,
    );
    await expect
      .configure({ soft: true })
      .poll(
        () =>
          choice.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
          }),
        { timeout: 1500 },
      )
      .toBe(true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    for (const [mode, expand] of [
      ['Work', true],
      ['Personal', false],
      ['All accounts', true],
    ] as const) {
      const toggle = page.getByRole('button', { name: expand ? 'Expand navigation' : 'Collapse navigation' });
      if (await toggle.isVisible()) await toggle.click();
      await page.getByTestId('account-mode').click();
      await Promise.all([
        page.waitForEvent('domcontentloaded'),
        page.getByRole('menuitemradio', { name: mode, exact: true }).click(),
      ]);
      await expect(page.getByTestId('account-mode')).toHaveAccessibleName('Accounts: ' + mode);
      await expect
        .soft(page.getByRole('button', { name: expand ? 'Collapse navigation' : 'Expand navigation' }))
        .toBeVisible({ timeout: 1500 });
    }
  } finally {
    await app.close();
    owned.cleanup();
  }
});

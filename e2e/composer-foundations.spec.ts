import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test';
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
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
import { createTestProfile, launchBriefForTest, launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';
import { readonlyRows } from './helpers/readonlySql';
import { holdRequest } from './helpers/heldRequest';
import {
  ANCHOR,
  FAMILY,
  accountId as whatsappAccountId,
  count,
  counters as whatsappCounters,
  launchEnv as whatsappLaunchEnv,
  link as linkWhatsapp,
  openConversation as openWhatsappConversation,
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

/** Posts the Slack fixture helper recorded, over every linked store of the profile. */
function slackPostCount(profile: string): number {
  const root = join(profile, 'slack', 'stores');
  if (!existsSync(root)) return 0;
  return readdirSync(root).reduce((sum, name) => {
    const file = join(root, name, '.fixture-state.json');
    return sum + (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { posts?: number }).posts ?? 0) : 0);
  }, 0);
}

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
    await page.evaluate(() => window.brief.connectConnector('gmail'));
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
      SLACRAWL_STUB_NOW: String(Date.now() - 3_600_000),
      BRIEF_NOTESTORE_PATH: join(owned.root, 'absent'),
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    await page.getByTestId('slack-sign-in-choose').click();
    await expect(page.getByTestId('slack-picker')).toBeVisible();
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
    await input.fill('anna');
    const option = page.getByRole('option').filter({ hasText: /anna/i }).first();
    await expect(option).toBeVisible();
    await input.press('ArrowDown');
    await input.press('Enter');
    const chip = page.locator('.chat-recipient-chip');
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
    await input.fill('anna');
    await expect(option).toBeVisible();
    await option.click();
    await remove.click();
    await expect(input).toBeFocused();
    await input.fill('anna');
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
    await body.fill('hello world');
    await body.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, 5));
    await composer.getByRole('button', { name: 'Bold', exact: true }).click();
    await expect(body).toHaveValue('*hello* world');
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
    await expect(body).toHaveValue('*hello* world');
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(owned.profileDir, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body === '*hello* world',
        ),
      )
      .toBe(true);
    // The emoji control: first footer icon, inserts at the cursor, returns focus to the field, sends nothing.
    expect(await actionIcons(composer)).toEqual(['Emoji', 'Mention', 'Preview']);
    await body.evaluate((field: HTMLTextAreaElement) =>
      field.setSelectionRange(field.value.length, field.value.length),
    );
    await chooseEmoji(page, composer, 'waving', 'waving hand');
    await expect(body).toHaveValue('*hello* world👋');
    await expect(body).toBeFocused();
    expect(await body.evaluate((field: HTMLTextAreaElement) => [field.selectionStart, field.selectionEnd])).toEqual([
      15, 15,
    ]);
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(owned.profileDir, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body === '*hello* world👋',
        ),
      )
      .toBe(true);
    expect(slackPostCount(owned.profileDir)).toBe(0);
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
        ...whatsappLaunchEnv(owned.root),
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: ANCHOR,
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
        IMSG_STUB_SEND_STATE: imessageState,
      }).filter((entry): entry is [string, string] => entry[1] != null),
    ),
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await linkWhatsapp(page);
    await expect.poll(() => whatsappAccountId(profile), { timeout: 30_000 }).not.toBeNull();
    const whatsappAccount = whatsappAccountId(profile)!;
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
    // An idle, empty timeline composer keeps Mention out of its row until the person focuses it.
    expect(await actionIcons(whatsapp)).toEqual(['Attach files', 'Emoji']);
    await whatsappBody.focus();
    await expect.poll(() => actionIcons(whatsapp)).toEqual(['Attach files', 'Emoji', 'Mention']);
    await whatsappBody.fill('See you');
    await chooseEmoji(page, whatsapp, 'waving', 'waving hand');
    await expect(whatsappBody).toHaveValue('See you👋');
    await expect(whatsappBody).toBeFocused();
    await expect
      .poll(() =>
        readonlyRows<{ body: string }>(join(profile, 'brief.db'), 'SELECT body FROM chat_drafts').some(
          (draft) => draft.body === 'See you👋',
        ),
      )
      .toBe(true);
    expect(whatsappCounters(profile)).toEqual({ briefSends: 0, briefUploads: 0, briefCreates: 0 });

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
    expect(whatsappCounters(profile).briefSends).toBe(0);
  } finally {
    await app.close();
    owned.cleanup();
  }
});

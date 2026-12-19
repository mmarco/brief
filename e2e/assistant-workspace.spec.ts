import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAskLab } from './helpers/askLab';
import { text } from './helpers/scriptedModel';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { SLACK_ACME, slackAccountId, slackFixture } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import { chooseDefaultSlackCorpus, defaultSlackCorpus } from './helpers/slackFixtureDefaultCorpus';
import { connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';
import { whatsappFixture } from './helpers/whatsappSending';

const viewport = { width: 1440, height: 1100 };
const output = resolve('test-results/assistant-workspace/app');
const sidebar = (page: Page) =>
  page.getByRole('complementary').filter({ has: page.getByRole('navigation', { name: 'Shared navigation' }) });

test('Assistant and messaging captures the six reference states and keeps draft and navigation owners', async () => {
  test.setTimeout(420_000);
  mkdirSync(output, { recursive: true });
  const lab = await createAskLab();
  try {
    const page = await lab.launch({
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_WHATSAPP_FIXTURE: '1',
    });
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    // The fixture pages (add-browser-session-sources group 17): Gmail with the removed default six, the fixture
    // WhatsApp Web, and Slack with the removed default corpus and #eng chosen.
    const app = lab.app();
    const profile = resolve(lab.dir, 'profile');
    await connectGmailDefaultSix(app, page, profile);
    // Ben's chat, as the removed corpus held it: the browser path verifies a typed number by its direct chat.
    await connectWhatsappFixtureWith(app, page, profile, [
      {
        jid: '14155552672@c.us',
        name: 'Ben',
        messages: [{ id: 'BEN1', at: Date.now() - 3_600_000, text: 'See you Saturday', senderName: 'Ben' }],
      },
    ]);
    await connectSlackFixtureWith(app, page, profile, () =>
      addSlackCorpus(app, SLACK_ACME.team, defaultSlackCorpus(Date.now())),
    );
    await chooseDefaultSlackCorpus(page, slackAccountId(profile, SLACK_ACME), ['D1ANA', 'G1TRIO', 'C1DESIGN', 'C3ENG']);
    await slackFirstImportDone(profile);
    /** What reached the fixture WhatsApp Web and Slack: no write may. */
    const counters = async () => ({
      whatsapp: (await whatsappFixture(app).sends()).length,
      slack: (await slackFixture(app).posts(SLACK_ACME.team)).length,
    });
    await lab.selectBackend('ollama');
    await expect
      .poll(() => page.evaluate(() => window.brief.composeAccounts()), { timeout: 30_000 })
      .toEqual(expect.arrayContaining([expect.objectContaining({ provider: 'gmail' })]));

    // Navigation starts as the icon rail; these references show the wide sidebar (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    const shot = (name: string): Promise<Buffer> =>
      page.screenshot({ path: resolve(output, `${name}.png`), animations: 'disabled' });
    const newMessage = sidebar(page).getByRole('link', { name: 'New message' });
    const sourcePicker = sidebar(page).getByRole('button', { name: 'Manage sources' });
    const inboxLink = sidebar(page).locator('.sidebar__inbox-link');
    const list = page.getByTestId('chats-column');
    const question = page.getByTestId('ask-question');
    const compose = page.getByTestId('message-compose');
    const sendVia = compose.getByRole('combobox', { name: 'Send via' });
    const width = (selector: string) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().width);
    const geometry = {
      sidebar: await sidebar(page).boundingBox(),
      search: await page.locator('.top-bar .search-bar__control').boundingBox(),
      favorites: await sidebar(page).locator('.chat-rail-heading--favorites').boundingBox(),
    };
    expect(geometry.favorites?.height).toBeCloseTo(32, 1);

    await page.evaluate(async () =>
      window.brief.setInboxNavigation({
        ...(await window.brief.inboxNavigation()),
        choice: { kind: 'source', source: 'gmail', accountId: null },
        filtersShown: false,
        filtersRowShown: false,
      }),
    );
    await inboxLink.click();
    const recent = sidebar(page).getByTestId('chat-recent-list');
    await expect(recent.locator('[data-conversation-kind="channel"]').first()).toBeVisible({ timeout: 45_000 });
    await expect(recent.locator('[data-conversation-kind="direct"]').first()).toBeVisible();
    await page.evaluate(async () => {
      const rows = await window.brief.chatConversations({
        scope: { sources: ['slack', 'whatsapp'], accountIds: [] },
        kinds: ['channel', 'direct'],
        order: 'recent',
      });
      for (const { source, accountId, nativeConversationId } of rows.items
        .filter((row) => row.kind === 'direct')
        .slice(0, 2))
        await window.brief.setChatFavorite(
          { kind: 'conversation', conversation: { source, accountId, nativeConversationId } },
          true,
        );
    });
    await expect(sidebar(page).getByTestId('chat-favorite-list').locator('a').first()).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Prioritized' })).toBeVisible();
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    const inboxRow = page.getByTestId('inbox-row').filter({ hasText: 'Q3 launch sync' }).first();
    await expect(inboxRow).toBeVisible({ timeout: 45_000 });
    await inboxRow.click();
    await expect(page.getByTestId('conversation-reader-frame').locator('.mail-reader__body').last()).toBeVisible();
    const inboxWidth = await width('.brief-inbox__list-pane');
    const inboxReaderWidth = await width('[data-testid="conversation-reader-frame"]');
    const newMessageHeight = await newMessage.evaluate((node) => node.getBoundingClientRect().height);
    const prioritizedTabHeight = await page
      .getByRole('tab', { name: 'Prioritized' })
      .evaluate((node) => node.getBoundingClientRect().height);
    expect(prioritizedTabHeight).toBe(newMessageHeight);
    await shot('inbox-shared-sidebar');
    const pickerBox = await sourcePicker.boundingBox();
    await sourcePicker.click();
    // Teams is a real source since #345: its choice shows Teams chats, so it is enabled.
    await expect(page.getByRole('menuitemcheckbox', { name: /MS Teams/ })).toBeEnabled();
    const menuBox = await page.getByRole('menu').boundingBox();
    await shot('inbox-show-sources');
    await page.keyboard.press('Escape');
    await expect(sourcePicker).toBeFocused();
    await sourcePicker.press('Enter');
    await expect(page.getByRole('menu').getByText('Show sources')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sourcePicker).toBeFocused();

    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(list.getByText('No saved questions yet.')).toBeVisible();
    await expect(question).toBeFocused();
    await expect(question).toHaveAttribute('placeholder', 'e.g. What should I follow up on?');
    await page.getByTestId('ask-send').click();
    await expect(question).toBeFocused();
    expect(lab.model.requests).toHaveLength(0);
    await page.mouse.move(705, 62);
    await question.blur();
    const firstQuestionWidth = await width('.assistant-first-question');
    await shot('assistant-first-question');
    lab.model.script(() =>
      text('The checkout regression test is still open. QA will confirm the fix before the release.'),
    );
    await question.fill('What is still open for Thursday’s release?');
    await question.press('Enter');
    await expect(page.locator('.ask-answer__text')).toContainText('The checkout regression test is still open.');
    await expect(list.locator('.chats__preview')).toContainText('The checkout regression test is still open.');
    await expect(question).toHaveAttribute('placeholder', 'Ask a follow-up...');
    const assistantWidth = await width('.assistant-workspace__list');
    const assistantReaderWidth = await width('.brief-ask__primary');
    expect(assistantWidth).toBe(inboxWidth);
    expect(assistantReaderWidth).toBe(inboxReaderWidth);
    await shot('assistant-saved-sessions');
    const sessionUrl = page.url();
    const selected = list.getByRole('link', { name: /What is still open/ });
    const collapse = page.getByRole('button', { name: 'Collapse conversation' });
    await question.fill('Keep this follow-up');
    await collapse.click();
    await expect(list).toBeVisible();
    await expect(question).toBeHidden();
    await expect(page).toHaveURL(sessionUrl);
    await expect(selected).toBeFocused();
    await expect(selected).toHaveAttribute('aria-current', 'page');
    expect(await width('.assistant-workspace__list')).toBe(assistantWidth + assistantReaderWidth);
    await selected.click();
    await expect(question).toHaveValue('Keep this follow-up');
    await expect(collapse).toBeFocused();
    await expect(page).toHaveURL(sessionUrl);
    await collapse.click();
    expect(lab.model.requests).toHaveLength(1);
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page).toHaveURL(/#\/ask$/);

    const sendCounts = await counters();
    await newMessage.click();
    await expect(sendVia.locator('option:checked')).toHaveText(/^Gmail/);
    await expect(compose.getByLabel('Subject', { exact: true })).toBeVisible();
    await expect(compose.getByRole('button', { name: 'Cc', exact: true })).toBeVisible();
    await expect(compose.getByRole('button', { name: 'Bcc', exact: true })).toBeVisible();
    await page.mouse.move(705, 62);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const composeWidth = await width('.message-compose__panel');
    const composeGeometry = {
      panel: await compose.locator('.message-compose__panel').boundingBox(),
      sendVia: await sendVia.boundingBox(),
      body: await compose.locator('.email-body-editor__surface').boundingBox(),
    };
    expect(composeWidth).toBe(760);
    await shot('new-message-email');
    const waAccount = await sendVia.locator('option', { hasText: 'WhatsApp' }).first().getAttribute('value');
    expect(waAccount).toBeTruthy();
    await sendVia.selectOption(waAccount!);
    await expect(compose.getByLabel('Subject', { exact: true })).toHaveCount(0);
    await expect(compose.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await sendVia.blur();
    const chatBody = await compose.getByRole('textbox', { name: 'Message' }).boundingBox();
    await shot('new-message-chat');
    const body = compose.getByRole('textbox', { name: 'Message' });
    await body.fill('Keep this private draft');
    await newMessage.click();
    await expect(body).toBeFocused();
    await expect(body).toHaveText('Keep this private draft');
    await sendVia.selectOption({
      label: (await sendVia.locator('option', { hasText: 'Gmail' }).first().textContent())!,
    });
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Keep editing' }).click();
    await expect(body).toHaveText('Keep this private draft');
    expect(await counters()).toEqual(sendCounts);
    expect(lab.count('SELECT count(*) n FROM chat_drafts')).toBe(0);
    await body.clear();
    await compose.getByText('WhatsApp recipient options', { exact: true }).click();
    await compose.getByLabel('New WhatsApp number').fill('+14155552672');
    await expect(compose.getByRole('button', { name: 'Attach files' })).toBeEnabled();
    await compose.getByRole('button', { name: 'Review message' }).click();
    const preparedBody = compose.locator('.chat-composer').getByRole('textbox', { name: 'Message' });
    await expect(preparedBody).toBeVisible();
    await preparedBody.fill('Save this before changing Send via.');
    const gmailAccount = await sendVia
      .locator('option', { hasText: /^Gmail/ })
      .first()
      .getAttribute('value');
    await sendVia.selectOption(gmailAccount!);
    await expect(compose.getByLabel('Subject', { exact: true })).toBeVisible();
    await expect
      .poll(() => lab.count("SELECT count(*) n FROM chat_drafts WHERE body='Save this before changing Send via.'"))
      .toBe(1);
    expect(await counters()).toEqual(sendCounts);
    await compose.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page).toHaveURL(/#\/ask$/);

    await page.setViewportSize({ width: 900, height: 900 });
    await expect(list).toBeVisible();
    await expect(question).toBeHidden();
    await list.getByRole('link', { name: /What is still open/ }).click();
    await expect(list).toBeHidden();
    await expect(question).toBeVisible();
    await collapse.click();
    await expect(selected).toBeFocused();
    await list.getByRole('button', { name: 'New conversation' }).click();
    await expect(question).toBeFocused();
    await expect(question).toHaveValue('');

    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'dark');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect(page.locator('.brief-theme').first()).toHaveAttribute('data-theme', 'dark');
    await shot('assistant-compact-dark');
    writeFileSync(
      resolve(output, 'measurements.json'),
      JSON.stringify(
        {
          viewport,
          inboxWidth,
          inboxReaderWidth,
          assistantWidth,
          assistantReaderWidth,
          firstQuestionWidth,
          composeWidth,
          newMessageHeight,
          prioritizedTabHeight,
          ...geometry,
          menu: menuBox,
          picker: pickerBox,
          compose: composeGeometry,
          chatBody,
        },
        null,
        2,
      ),
    );
  } finally {
    await lab.cleanup();
  }
});

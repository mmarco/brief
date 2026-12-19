/**
 * New message with the WhatsApp fixture (messaging-polish D5, D7; e2e/helpers/whatsappSending.ts): Send opens the
 * conversation with Sent, an uncertain send opens it with Not confirmed, and a draft resumes from Drafts and its Send
 * opens the conversation. The no-Contact card has no spec here: the fixture's senders all get a Contact.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { ANA, connectWhatsappFixture, launchWhatsappFixture, whatsappFixture } from './helpers/whatsappSending';

test.describe.configure({ mode: 'serial', timeout: 240_000 });

let profile: ReturnType<typeof createTestProfile>;
let app: ElectronApplication | undefined;
let page: Page;
let account: string;

test.beforeAll(async () => {
  test.setTimeout(240_000);
  profile = createTestProfile();
  ({ app, page } = await launchWhatsappFixture(profile.profileDir));
  account = await connectWhatsappFixture(app, page, profile.profileDir);
});

test.afterAll(async () => {
  await app?.close();
  profile?.cleanup();
});

const go = (href: string) =>
  page.evaluate((to) => {
    location.hash = to;
  }, href);
const conversationUrl = (jid: string) =>
  new RegExp(`#/chat/conversation/${encodeURIComponent(account)}/${encodeURIComponent(jid)}\\?`);

/** From Inbox, New message to Ana with `text`, then Send. */
async function sendNewMessageToAna(text: string): Promise<void> {
  await go('/inbox');
  await go('/chat/new?compose=message');
  await expect(page.getByRole('heading', { name: 'New message', exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Send via' })).toHaveValue(account);
  await page.getByRole('combobox', { name: 'Add recipients' }).fill('Ana');
  await page.getByRole('listbox', { name: 'Known recipients' }).getByRole('option', { name: /Ana/ }).first().click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.locator('button.chat-start-draft', { hasText: 'Send' }).click();
}

/**
 * The conversation shows `text` (last, unless `last` is false): the send with Sent until the import, then the imported
 * message in its place.
 */
async function expectSent(text: string, last = true): Promise<void> {
  const history = page.getByTestId('chat-history');
  const shown = last ? history.locator('.chat-message').last() : history.locator('.chat-message', { hasText: text });
  await expect(shown).toContainText(text, { timeout: 60_000 });
  const pending = history.locator('.chat-message--pending', { hasText: text });
  if (await pending.count()) await expect(pending).toContainText('Sent');
  await expect(history).not.toContainText('Not confirmed');
  await expect(history).not.toContainText('Not sent');
  await expect(pending).toHaveCount(0, { timeout: 60_000 });
  await expect(history.locator('.chat-message', { hasText: text })).toHaveCount(1);
}

test('WhatsApp New message Send opens the conversation with Sent, and Back returns before New message', async () => {
  const text = `New message fixture ${Date.now()}`;
  await sendNewMessageToAna(text);
  await expect(page).toHaveURL(conversationUrl(ANA), { timeout: 60_000 });
  await expectSent(text);
  expect((await whatsappFixture(app!).sends()).map((send) => send.text)).toContain(text);
  await page.goBack();
  await expect(page).toHaveURL(/#\/inbox$/);
});

test('a New message draft resumes from Drafts, and its Send opens the conversation', async () => {
  const text = `Drafts fixture ${Date.now()}`;
  await go('/inbox');
  await go('/chat/new?compose=message');
  await page.getByRole('combobox', { name: 'Add recipients' }).fill('Ana');
  await page.getByRole('listbox', { name: 'Known recipients' }).getByRole('option', { name: /Ana/ }).first().click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  // Attach files prepares the draft; the user cancels the file choice, and the draft keeps the text.
  await app!.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  });
  await page.getByRole('button', { name: 'Attach files', exact: true }).click();
  await expect(page.locator('.chat-composer__status')).toContainText('Saved locally', { timeout: 30_000 });

  // Leave, then come back to a fresh New message and resume the draft from Drafts.
  await go('/inbox');
  await go('/chat/new?compose=message');
  await page.getByRole('button', { name: /^Drafts · \d+$/ }).click();
  await page.getByRole('complementary', { name: 'Drafts' }).getByRole('button').filter({ hasText: text }).click();
  await expect(page).toHaveURL(/#\/chat\/draft\//);
  const resumed = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(resumed).toHaveText(text);
  await page.locator('button.chat-send').click();
  await expect(page).toHaveURL(conversationUrl(ANA), { timeout: 60_000 });
  // Two sends within seconds of each other: the fixture's import order between them is not this check's subject.
  await expectSent(text, false);
  expect((await whatsappFixture(app!).sends()).filter((send) => send.text === text)).toHaveLength(1);
});

// Last: the uncertain send stays in Ana's history after this test.
test('an uncertain New message send opens the conversation with Not confirmed, Check and Send again', async () => {
  const text = `Uncertain fixture ${Date.now()}`;
  // The fixture refuses the write after dispatch: the part is uncertain.
  await whatsappFixture(app!).nextWrite('fail');
  await sendNewMessageToAna(text);
  await expect(page).toHaveURL(conversationUrl(ANA), { timeout: 60_000 });
  // The send shows under its message with its state, until a Check settles it.
  const sent = page.getByTestId('chat-history').locator('.chat-message', { hasText: text });
  await expect(sent).toContainText('Not confirmed by WhatsApp', { timeout: 60_000 });
  await expect(sent.getByRole('button', { name: 'Check delivery' })).toBeVisible();
  await expect(sent.getByRole('button', { name: /^Send again/ })).toBeVisible();
});

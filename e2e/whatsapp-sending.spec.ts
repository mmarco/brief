/**
 * A new WhatsApp number on the browser path with fixture pages (add-browser-session-sources task 17.7;
 * e2e/helpers/whatsappSending.ts): Continue verifies the number in WhatsApp Web's chat list, a double click on Send and
 * a keyboard Send each dispatch once.
 */
import { expect, test, type ElectronApplication } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import {
  count,
  connectWhatsappFixture,
  launchWhatsappFixture,
  openConversation,
  whatsappFixture,
} from './helpers/whatsappSending';

// The keyboard Send acceptance runs in the serial foreground lane with its owned fixture profile.
test.describe.configure({ timeout: 240_000 });

test('new-number Continue verifies the recipient; duplicate Send and keyboard Send each dispatch once', async () => {
  const profile = createTestProfile();
  const dir = profile.profileDir;
  let app: ElectronApplication | undefined;
  try {
    let page;
    ({ app, page } = await launchWhatsappFixture(dir));
    const account = await connectWhatsappFixture(app, page, dir);
    // Ben wrote first: WhatsApp lists his chat, Brief holds none of it yet.
    await whatsappFixture(app).addChat({ jid: '14155552672@c.us', name: 'Ben', messages: [] });
    await page.evaluate(() => {
      location.hash = '/chat/new';
    });
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await page.getByLabel('New WhatsApp number').fill('+14155552672');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeVisible({ timeout: 60_000 });
    expect(await whatsappFixture(app).sends()).toEqual([]);
    const first = `New number fixture ${Date.now()}`;
    await composer.fill(first);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click({ clickCount: 2 });
    const outgoing = (body: string) =>
      count(
        dir,
        "SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=? AND body=? AND direction='outgoing'",
        account,
        body,
      );
    await expect.poll(() => outgoing(first), { timeout: 60_000 }).toBe(1);
    expect((await whatsappFixture(app).sends()).map((s) => s.text)).toEqual([first]);

    // The sent draft is done; Ben's conversation now holds the message and its composer.
    await openConversation(page, account, '14155552672@s.whatsapp.net');
    const second = `Keyboard fixture ${Date.now()}`;
    await composer.fill(second);
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.evaluate(() => {
      location.hash = '/inbox/drafts';
    });
    await page.getByTestId('inbox-outbox-list').getByText(second).click();
    const resumed = page.getByTestId('inbox-local-draft').getByRole('textbox', { name: 'Message', exact: true });
    await expect(resumed).toHaveValue(second);
    await resumed.press('ControlOrMeta+Enter');
    await expect.poll(() => outgoing(second), { timeout: 60_000 }).toBe(1);
    expect((await whatsappFixture(app).sends()).map((s) => s.text)).toEqual([first, second]);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

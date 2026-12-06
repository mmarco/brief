import { test, expect } from '@playwright/test';
import { createAskLab } from './helpers/askLab';
import { text } from './helpers/scriptedModel';
import { openContactDetails } from './helpers/contactDetails';

test('Ask send keeps its square and saved-thread Delete keeps its fine target while coarse targets stay usable', async ({}, info) => {
  test.setTimeout(120_000);
  const lab = await createAskLab();
  lab.model.script((request) => text(request.tools?.length ? 'Fixture answer.' : 'Fixture saved question'));
  try {
    const page = await lab.launch();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await lab.selectBackend('llamacpp');
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    const question = page.getByTestId('ask-page').getByTestId('ask-question');
    await question.fill('Fixture target measurement');
    await question.press('Enter');
    await expect(page.locator('.ask-answer__text')).toContainText('Fixture answer.', { timeout: 30_000 });
    const send = page.getByTestId('ask-send');
    const remove = page.locator('.chats__delete').first();
    await expect(remove).toBeAttached();
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const coarse of [false, true]) {
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: coarse });
        await remove.focus();
        const sendBox = (await send.boundingBox())!;
        const removeBox = (await remove.boundingBox())!;
        expect.soft(sendBox.width, `send width, coarse=${coarse}`).toBe(36);
        expect.soft(sendBox.height, `send height, coarse=${coarse}`).toBe(36);
        if (coarse) {
          expect.soft(removeBox.width).toBeGreaterThanOrEqual(44);
          expect.soft(removeBox.height).toBeGreaterThanOrEqual(44);
        } else {
          expect.soft(removeBox.width).toBe(28);
          expect.soft(removeBox.height).toBe(36);
        }
        await page.screenshot({ path: info.outputPath(`action-targets-${coarse ? 'coarse' : 'fine'}.png`) });
      }
      const contact = await page.evaluate(() =>
        window.brief.createContact({ name: 'Identity target fixture', identities: [] }),
      );
      await page.evaluate((id) => {
        location.hash = `/contact/${id}`;
      }, contact.contactId);
      await openContactDetails(page, contact.contactId);
      await page.getByTestId('contact-attach').click();
      await page.getByTestId('attach-identity-value').fill('target@example.test');
      await page.getByTestId('attach-identity-value').press('Enter');
      await page.getByTestId('attach-identity-confirm').click();
      const corrections = page.getByTestId('identity-actions-email-target@example.test');
      await expect(corrections).toBeVisible();
      for (const coarse of [false, true]) {
        await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: coarse });
        await corrections.focus();
        const box = (await corrections.boundingBox())!;
        expect.soft(box.width).toBe(coarse ? 44 : 28);
        expect.soft(box.height).toBe(coarse ? 44 : 36);
      }
    } finally {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await cdp.detach();
    }
  } finally {
    await lab.close();
  }
});

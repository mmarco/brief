import { expect, test } from '@playwright/test';
import { createAskLab } from './helpers/askLab';
import { captureFoundationControls } from './helpers/foundationCapture';
import { text } from './helpers/scriptedModel';

for (const host of ['page', 'pane'] as const) {
  test(`Ask ${host} actions retain keyboard, Copy, branches, drafts and Stop`, async ({}, info) => {
    test.setTimeout(180_000);
    const lab = await createAskLab();
    let starts = 0;
    let slow = false;
    lab.model.script((request) => {
      if (!request.tools?.length) return text('Pilot title');
      starts++;
      return slow ? text(['Partial answer. ', 'Wait. ', 'End.'], { delayMs: 1800 }) : text(`**Answer ${starts}**.`);
    });
    try {
      const page = await lab.launch();
      await page.setViewportSize({ width: 1440, height: 1000 });
      await lab.selectBackend('llamacpp');
      const contactId =
        host === 'pane'
          ? (await page.evaluate(() => window.brief.createContact({ name: 'Ask Pilot', identities: [] }))).contactId
          : null;
      await page.evaluate((id) => {
        location.hash = id ? `/contact/${id}` : '/ask';
      }, contactId);
      const workspace = host === 'pane' ? page.getByTestId('contact-rail-ask') : page.getByTestId('ask-page');
      const question = workspace.getByTestId('ask-question');
      await question.fill('A fixture question');
      await question.press('Enter');
      await expect(workspace.locator('.ask-answer__text')).toContainText('Answer 1', { timeout: 30_000 });
      const regenerate = workspace.getByTestId('ask-regenerate');
      await expect(regenerate).toBeEnabled();
      await question.fill('Unsent draft stays exactly here');
      const copy = workspace.getByTestId('ask-copy');
      await page.evaluate(() => {
        const original = navigator.clipboard.writeText.bind(navigator.clipboard);
        const owner = window as typeof window & { foundationCopies?: string[] };
        owner.foundationCopies = [];
        navigator.clipboard.writeText = async (value) => {
          owner.foundationCopies!.push(value);
          await original(value);
        };
      });
      const clipboardBefore = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
      try {
        await copy.focus();
        await page.keyboard.press('Space');
        expect(
          await page.evaluate(() => (window as typeof window & { foundationCopies: string[] }).foundationCopies),
        ).toEqual(['**Answer 1**.']);
        expect(starts).toBe(1);
      } finally {
        if (clipboardBefore !== null)
          await page.evaluate((value) => navigator.clipboard.writeText(value), clipboardBefore);
      }
      await regenerate.focus();
      await page.keyboard.press('Enter');
      await expect(workspace.getByTestId('ask-branches')).toContainText('2/2');
      await expect(regenerate).toBeEnabled();
      expect(starts).toBe(2);
      const previous = workspace.getByRole('button', { name: 'Previous answer', exact: true });
      const next = workspace.getByRole('button', { name: 'Next answer', exact: true });
      await expect(next).toBeDisabled();
      await previous.focus();
      await page.keyboard.press('Space');
      await expect(workspace.getByTestId('ask-branches')).toContainText('1/2');
      await expect(previous).toBeDisabled();
      await next.focus();
      await page.keyboard.press('Enter');
      await expect(workspace.getByTestId('ask-branches')).toContainText('2/2');
      expect(starts).toBe(2);
      await expect(question).toHaveValue('Unsent draft stays exactly here');
      await captureFoundationControls(
        page,
        workspace.locator('.ask-answer__actions'),
        copy,
        info,
        'consolidate-ask-pilot',
        `ask-${host}`,
      );
      if (host === 'pane') {
        const compact = await copy.boundingBox();
        expect(compact!.height).toBe(28);
        expect(await copy.evaluate((button) => getComputedStyle(button).borderWidth)).toBe('0px');
        await workspace.getByTestId('contact-ask-open').click();
        await page
          .getByRole('navigation', { name: 'Navigation history' })
          .getByRole('button', { name: /^Back/ })
          .click();
        await expect(question).toHaveValue('Unsent draft stays exactly here');
        expect(starts).toBe(2);
      }
      for (let cycle = 0; cycle < 2; cycle++) {
        slow = true;
        await regenerate.click();
        await expect(workspace.locator('.ask-answer__text')).toContainText('Partial answer.', { timeout: 15_000 });
        await expect(previous).toBeDisabled();
        await expect(next).toBeDisabled();
        await expect(copy).toHaveCount(0);
        const stop = workspace.getByTestId('ask-stop');
        await stop.focus();
        await page.keyboard.press(cycle === 0 ? 'Space' : 'Enter');
        await expect(stop).toHaveCount(0);
        await expect(copy).toBeVisible();
        await expect(question).toHaveValue('Unsent draft stays exactly here');
        expect(starts).toBe(3 + cycle);
      }
    } finally {
      await lab.cleanup();
    }
  });
}

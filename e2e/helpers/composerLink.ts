import { expect, type Locator, type Page } from '@playwright/test';

export const guideURL = 'https://example.com/guide';

export async function addComposerLink(page: Page, composer: Locator, field: Locator, phrase: string, mail: boolean) {
  await field.focus();
  await field.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.textContent?.indexOf(text) ?? -1;
      if (start < 0) continue;
      window.getSelection()!.setBaseAndExtent(node, start, node, start + text.length);
      return;
    }
    throw new Error('Missing draft text');
  }, phrase);
  await composer.getByRole('button', { name: 'Link', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add link' });
  await expect(dialog.getByLabel('Text', { exact: true })).toHaveValue(phrase);
  const url = dialog.getByLabel('Link', { exact: true });
  await expect(url).toBeFocused();
  await url.fill(guideURL);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(field.getByRole('link', { name: phrase, exact: true })).toHaveAttribute(
    mail ? 'href' : 'title',
    guideURL,
  );
  await expect(field).toBeFocused();
}

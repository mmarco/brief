/**
 * Open one Settings page the way a person does (settings-brand-accounts):
 * the sidebar's Settings link, then the section in the Settings list.
 */
import { expect, type Page } from '@playwright/test';

export type SettingsSection =
  | 'content'
  | 'general'
  | 'people'
  | 'ask'
  | 'search'
  | 'search-and-assistant'
  | 'apple'
  | 'google'
  | 'whatsapp'
  | 'obsidian'
  | 'slack'
  | 'microsoft';

export async function openSettings(
  page: Page,
  section: SettingsSection,
  options: { readyAction?: string } = {},
): Promise<void> {
  const settings = page.locator('.chat-rail-footer').getByRole('link', { name: 'Settings', exact: true });
  if (!(await settings.isVisible()) && (await page.getByTestId('shell-nav-toggle').isVisible()))
    await page.getByTestId('shell-nav-toggle').click();
  await settings.click();
  await page.getByTestId(`settings-section-${section}`).click();
  if (options.readyAction) {
    const action = page.getByTestId(options.readyAction);
    // Parallel fixture startups can outlast the initial readonly status request.
    // Opt in only during connection setup; unavailable-state tests keep control.
    await expect
      .poll(
        async () => {
          const retry = page.getByRole('button', { name: 'Retry status', exact: true });
          if (await retry.isVisible()) await retry.click();
          return (await action.isVisible()) && (await action.isEnabled());
        },
        { timeout: 30_000, intervals: [500, 1_000, 2_000] },
      )
      .toBe(true);
  }
}

export const openContent = (page: Page) => openSettings(page, 'content');

/**
 * Pick an action from an app row's More menu (docs/DESIGN.md "App row"):
 * changing an app already on (Reimport, Disconnect…) lives there.
 */
export async function chooseFromMore(page: Page, menuTestId: string, itemTestId: string): Promise<void> {
  await page.getByTestId(menuTestId).click();
  await page.getByTestId(itemTestId).click();
}

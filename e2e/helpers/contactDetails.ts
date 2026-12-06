/**
 * The Contact page's rail opens on Ask about the Contact; the header's Edit shows the Contact details pane, and the
 * choice is the visit's (add-contact-ask-and-reply D144). A spec that uses a details control opens the pane first.
 */
import { expect, type Page } from '@playwright/test';

/**
 * Shows Contact details on the Contact page being opened. With `contactId`, it first waits for that Contact's page, so
 * an Edit press never lands on the page it is leaving. Already open (the same visit), it leaves the pane as it is.
 */
export async function openContactDetails(page: Page, contactId?: string): Promise<void> {
  if (contactId !== undefined)
    await expect(page.getByTestId('people-detail-page')).toHaveAttribute('data-contact-id', contactId, {
      timeout: 30_000,
    });
  const edit = page.getByTestId('contact-edit');
  await expect(async () => {
    if ((await edit.getAttribute('aria-pressed', { timeout: 2_000 })) !== 'true') await edit.click({ timeout: 2_000 });
    await expect(page.getByTestId('contact-rail-details')).toBeVisible({ timeout: 1_000 });
    await expect(edit).toHaveAttribute('aria-pressed', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}

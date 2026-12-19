import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { openContactDetails } from './helpers/contactDetails';

test('reviews observed names, approves into Known inheritance, undoes and links one identity', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-name-review-e2e-'));
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
  };
  try {
    app = await launchStockElectron(dir, env);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, dir);
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const rows = (await window.brief.listContactsPage({ limit: 50, filter: 'all', status: 'unknown' })).items;
            for (const row of rows) if ((await window.brief.contactNameSuggestions(row.id)).length) return row.id;
            return null;
          }),
        { timeout: 90_000 },
      )
      .not.toBeNull();
    const chosen = await page.evaluate(async () => {
      const rows = (await window.brief.listContactsPage({ limit: 50, filter: 'all', status: 'unknown' })).items;
      for (const row of rows) {
        const suggestions = await window.brief.contactNameSuggestions(row.id);
        if (suggestions.length) return { id: row.id, suggestion: suggestions[0]! };
      }
      throw Error('fixture contact with observed name missing');
    });
    await page.evaluate(() => {
      location.hash = '/contacts?filter=all&status=unknown&order=name';
    });
    // An earlier Unknown address opens the Unknown senders scope of All contacts (restructure-people-three-tabs).
    await expect(page).toHaveURL(/view=all&group=unknown/);
    await expect(page.getByTestId('people-group-picker')).toContainText('Unknown senders');
    await page.locator(`[data-contact-id="${chosen.id}"]`).click();
    // Name review lives in Contact details › Profile, behind the header's Edit (align-contact-page-with-mocks D1).
    await expect(page.getByRole('button', { name: 'Review name', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('contact-edit')).toHaveAttribute('aria-label', 'Edit, name to review');
    await openContactDetails(page, chosen.id);
    const details = page.getByRole('complementary', { name: 'Contact details' });
    const review = details.getByRole('region', { name: 'Review contact name' });
    const panel = details.getByRole('region', { name: 'Needs your attention' });
    await expect(review.getByRole('textbox', { name: 'Contact name' })).toHaveValue(chosen.suggestion.name);
    // Untouched, approval releases the Unknown default to the Known inheritance rather than Never (REV-02, D2).
    await expect(details.getByTestId('contact-approval-attention')).toContainText(
      'then By priority, from Everyone else.',
    );
    await review.getByRole('button', { name: 'View evidence', exact: true }).first().click();
    await expect(review.getByRole('list', { name: 'Name evidence' })).toContainText('Gmail');
    const screenshots = resolve('.superpowers/visual-checks/attention-rules');
    mkdirSync(screenshots, { recursive: true });
    for (const dark of [false, true])
      for (const compact of [false, true]) {
        await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
        await page.setViewportSize({ width: compact ? 760 : 1440, height: 1000 });
        await page.screenshot({
          path: join(screenshots, `review-${dark ? 'dark' : 'light'}-${compact ? 'compact' : 'wide'}.png`),
          fullPage: true,
        });
      }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ colorScheme: 'light' });
    await review.getByRole('button', { name: 'Approve name', exact: true }).click();
    await expect(review.getByRole('heading', { name: 'Name approved' })).toBeFocused();
    await expect(review).toContainText('By priority · From Everyone else');
    await expect(review).not.toContainText('This contact stays muted');
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const c = await window.brief.getContact(id);
          return { status: c?.status, level: c?.attention?.level, explicit: c?.attention?.explicit };
        }, chosen.id),
      )
      .toEqual({ status: 'known', level: 'priorities', explicit: false });
    await review.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(review.getByRole('button', { name: 'Approve name', exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate(async (id) => (await window.brief.getContact(id))?.status, chosen.id))
      .toBe('unknown');
    // A Never the user picks before approving is saved at once as an explicit choice, and approval keeps it (D2).
    await panel.getByRole('button', { name: 'Never', exact: true }).click();
    await expect
      .poll(() => page.evaluate(async (id) => (await window.brief.getContact(id))?.attention?.explicit, chosen.id))
      .toBe(true);
    await expect(details.getByTestId('contact-approval-attention')).toContainText('Approving a name keeps Never.');
    await review.getByRole('button', { name: 'Approve name', exact: true }).click();
    await expect(review.getByRole('heading', { name: 'Name approved' })).toBeFocused();
    await expect(review).toContainText('This contact stays muted');
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const c = await window.brief.getContact(id);
          return { status: c?.status, level: c?.attention?.level, explicit: c?.attention?.explicit };
        }, chosen.id),
      )
      .toEqual({ status: 'known', level: 'never', explicit: true });
    await review.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(review.getByRole('button', { name: 'Approve name', exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const c = await window.brief.getContact(id);
          return { status: c?.status, explicit: c?.attention?.explicit };
        }, chosen.id),
      )
      .toEqual({ status: 'unknown', explicit: true });
    const target = await page.evaluate(async () => {
      const c = await window.brief.createContact({ name: 'Approved Destination' });
      await window.brief.setContactAttention(c.contactId, 'always');
      return c.contactId;
    });
    await review.getByRole('button', { name: 'Link to an existing contact…', exact: true }).click();
    const link = page.getByRole('region', { name: 'Link to an existing contact' });
    await link.getByRole('searchbox', { name: 'Find an existing contact' }).fill('Approved Destination');
    await link.getByRole('button', { name: 'Approved Destination', exact: true }).click();
    await expect(link).toContainText('Always');
    // The Never chosen before approval stays after Undo (D2), so linking asks which attention the identity takes.
    await link.getByRole('checkbox', { name: 'Use this contact’s attention setting for this identity' }).check();
    await link.getByRole('button', { name: 'Confirm link', exact: true }).click();
    await expect(page.locator('.contact-header__name')).toHaveText('Approved Destination');
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const c = await window.brief.getContact(id);
          return { hash: location.hash, canonical: c?.id, level: c?.attention?.level };
        }, target),
      )
      .toMatchObject({ level: 'always' });
    await page.evaluate(() => {
      location.hash = '/contacts?view=attention';
    });
    await expect(page.locator('[data-board-card="unknown"]')).toContainText('Unknown');
    await page.evaluate(() => {
      location.hash = '/contacts?view=attention&rules=messages';
    });
    await page.getByTestId('conversation-rules-toggle').click();
    await expect(page.getByRole('region', { name: 'Conversation attention rules' })).toBeVisible();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// BUG-005 (UAT-A02-d): after an approval with Never, a Reset in the Contact's attention panel updates the approval
// result as well, so the page never shows two effective levels; Undo stays and refuses the stale restoration.
test('Reset after approval updates the approval result', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-name-review-reset-e2e-'));
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
  };
  try {
    app = await launchStockElectron(dir, env);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, dir);
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const rows = (await window.brief.listContactsPage({ limit: 50, filter: 'all', status: 'unknown' })).items;
            for (const row of rows) if ((await window.brief.contactNameSuggestions(row.id)).length) return row.id;
            return null;
          }),
        { timeout: 90_000 },
      )
      .not.toBeNull();
    const chosen = await page.evaluate(async () => {
      const rows = (await window.brief.listContactsPage({ limit: 50, filter: 'all', status: 'unknown' })).items;
      for (const row of rows) if ((await window.brief.contactNameSuggestions(row.id)).length) return row.id;
      throw Error('fixture contact with observed name missing');
    });
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, chosen);
    // Name review and the attention setting are both in Contact details, behind the header's Edit (D144, D1).
    await openContactDetails(page, chosen);
    const details = page.getByRole('complementary', { name: 'Contact details' });
    const review = details.getByRole('region', { name: 'Review contact name' });
    const panel = details.getByRole('region', { name: 'Needs your attention' });
    await expect(review.getByRole('textbox', { name: 'Contact name' })).not.toHaveValue('');
    await panel.getByRole('button', { name: 'Never', exact: true }).click();
    await expect(panel).toContainText('Set directly');
    await review.getByRole('button', { name: 'Approve name', exact: true }).click();
    await expect(review.getByRole('heading', { name: 'Name approved' })).toBeFocused();
    await expect(review).toContainText('This contact stays muted');
    await panel.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(panel).toContainText('From Everyone else');
    await expect(review).toContainText('By priority · From Everyone else');
    await expect(review).not.toContainText('This contact stays muted');
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const c = await window.brief.getContact(id);
          return { status: c?.status, level: c?.attention?.level, explicit: c?.attention?.explicit };
        }, chosen),
      )
      .toEqual({ status: 'known', level: 'priorities', explicit: false });
    await review.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(review.getByRole('alert')).toContainText('This contact changed after approval');
    await expect(review).toContainText('By priority · From Everyone else');
    await expect
      .poll(() => page.evaluate(async (id) => (await window.brief.getContact(id))?.status, chosen))
      .toBe('known');
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Search uses the shared top-bar field on the results page. The Assistant dock
 * opens without a question. Only the explicit shortcut sends the current text.
 */
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';

const shortcut = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';

test('a picked Contact scopes Search and reaches the first Assistant question once', async () => {
  const owned = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(owned.profileDir, { BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const { contactId } = await page.evaluate(async () => {
      await window.brief.setLlmSettings({ ask: { backend: 'ollama' } });
      return window.brief.createContact({ name: 'Dan Alpha', identities: [] });
    });
    await page.evaluate(() => {
      location.hash = '/search';
    });
    const search = page.locator('.top-bar .search-bar__input');
    await search.fill('What did  say about budget?');
    await search.evaluate((field: HTMLInputElement) => field.setSelectionRange(9, 9));
    await page.keyboard.insertText('@dan al');
    await expect(page.getByRole('option', { name: 'Dan Alpha' })).toBeVisible();
    await search.press('Enter');
    await expect(page.getByTestId('contact-mention')).toContainText('@Dan Alpha');
    const selectedProfile = page.locator(`.top-bar [data-contact-profile-trigger="${contactId}"]`);
    await expect(selectedProfile).toBeVisible();
    const triggerBox = (await selectedProfile.boundingBox())!;
    const chipBox = (await page.getByTestId('contact-mention').boundingBox())!;
    expect(triggerBox.x).toBe(chipBox.x);
    expect(triggerBox.width).toBe(chipBox.width);
    const caretBeforeHover = await search.evaluate((field: HTMLInputElement) => field.selectionStart);
    await selectedProfile.hover();
    await expect(page.getByRole('dialog', { name: 'Contact profile' })).toContainText('Dan Alpha');
    expect(await search.evaluate((field: HTMLInputElement) => field.selectionStart)).toBe(caretBeforeHover);
    // The field keeps the chip's token where @ was typed (inline-contact-mention-pill).
    await expect(search).toHaveValue(/^What did @Dan\u00a0Alpha\u2007+ say about budget\?$/);
    await expect
      .poll(() => page.evaluate(() => new URLSearchParams(location.hash.split('?')[1]).get('contact')))
      .toBe(contactId);
    const searchHash = await page.evaluate(() => location.hash);
    await expect(page.locator('.search-panel--dropdown')).toHaveCount(0);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Assistant', exact: true })).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe(searchHash);
    await search.press(shortcut);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(searchHash);
    const questions = () => {
      const db = new Database(join(owned.profileDir, 'brief.db'), { readonly: true });
      try {
        return db.prepare("SELECT content, contact_mention FROM chat_messages WHERE role='user'").all();
      } finally {
        db.close();
      }
    };
    await expect.poll(questions).toEqual([
      {
        content: 'What did @Dan Alpha say about budget?',
        contact_mention: JSON.stringify({ contactId, start: 9, end: 19 }),
      },
    ]);
    await expect(page.locator(`.assistant-transcript [data-contact-profile-trigger="${contactId}"]`)).toBeVisible();
    await page.getByRole('button', { name: 'Collapse Assistant', exact: true }).click();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    expect(questions()).toHaveLength(1);
    const savedMention = page.locator(`.assistant-transcript [data-contact-profile-trigger="${contactId}"]`);
    await savedMention.hover();
    const preview = page.getByRole('dialog', { name: 'Contact profile' });
    const profile = preview.getByRole('link', { name: 'View profile for Dan Alpha', exact: true });
    const name = preview.locator('strong');
    await expect(profile).toBeVisible();
    await preview.locator('.avatar').click();
    await expect(profile).toBeVisible();
    await name.hover();
    await expect(name).toHaveCSS('text-decoration-line', 'none');
    await expect(profile).toHaveCSS('text-decoration-line', 'none');
    const restingWidth = (await preview.boundingBox())!.width;
    await profile.hover();
    await expect(profile).toHaveCSS('text-decoration-line', 'underline');
    await expect(profile).toHaveCSS('font-weight', '700');
    expect((await preview.boundingBox())!.width).toBe(restingWidth);
    await profile.click();
    await expect(page.getByTestId('people-detail-page')).toHaveAttribute('data-contact-id', contactId);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('the picked Contact chip stays where @ was typed and fits the top bar', async () => {
  const owned = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(owned.profileDir, { BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(async () => {
      await window.brief.createContact({ name: 'Dan Alpha', identities: [] });
      await window.brief.createContact({ name: 'Eve', identities: [] });
      await window.brief.createContact({ name: 'Kit 202 555 0146', identities: [] });
    });
    // The token's figure-space count is fitted to the chip, so read it from the field.
    const tokenPattern = /@Dan\u00a0Alpha\u2007+/;
    const search = page.locator('.top-bar .search-bar__input');
    const control = page.locator('.top-bar .search-bar__control');
    const chip = page.locator('.top-bar [data-testid="contact-mention"]');
    // The chip label fits without an ellipsis (review: short names were cut).
    const labelFits = (): Promise<boolean> =>
      chip
        .locator('span')
        .first()
        .evaluate((el) => el.scrollWidth <= el.clientWidth);
    await search.fill('Q4 planning ');
    await page.keyboard.insertText('@dan al');
    await expect(page.getByRole('option', { name: 'Dan Alpha' })).toBeVisible();
    await search.press('Enter');
    await page.keyboard.insertText(' notes');
    await expect(search).toHaveValue(/^Q4 planning @Dan\u00a0Alpha\u2007+ notes$/);

    const field = (await control.boundingBox())!;
    const input = (await search.boundingBox())!;
    const box = (await chip.boundingBox())!;
    expect(Math.round(box.height * 100) / 100).toBeLessThanOrEqual(22);
    expect(box.y).toBeGreaterThanOrEqual(field.y);
    expect(box.y + box.height).toBeLessThanOrEqual(field.y + field.height);
    // "Q4 planning" is in front of the chip.
    expect(box.x).toBeGreaterThan(input.x + 60);
    expect(box.x + box.width).toBeLessThan(input.x + input.width);
    expect(await labelFits()).toBe(true);

    // A long query scrolls the field: the chip moves with its text and the layer clips it to the field.
    await search.press('End');
    await page.keyboard.insertText(' and the follow-up from the Lisbon offsite with everyone on the team'.repeat(2));
    await expect.poll(async () => (await chip.boundingBox())!.x).toBeLessThan(box.x);
    const layer = (await page.locator('.top-bar .inline-mention__layer').boundingBox())!;
    expect(layer.x).toBeGreaterThanOrEqual(field.x);
    expect(layer.x + layer.width).toBeLessThanOrEqual(field.x + field.width);

    // Backspace after the chip selects it; a second Backspace removes it and keeps the text.
    const token = (await search.inputValue()).match(tokenPattern)![0];
    await search.evaluate((el: HTMLInputElement, t: string) => {
      const end = el.value.indexOf(t) + t.length;
      el.setSelectionRange(end, end);
    }, token);
    await search.press('Backspace');
    await expect(chip).toHaveAttribute('data-selected', 'true');
    await search.press('Backspace');
    await expect(chip).toHaveCount(0);
    await expect(search).toHaveValue(/^Q4 planning {2}notes and the follow-up/);

    await search.fill('ask ');
    await page.keyboard.insertText('@eve');
    await expect(page.getByRole('option', { name: 'Eve' })).toBeVisible();
    await search.press('Enter');
    await expect(chip).toContainText('@Eve');
    expect(await labelFits()).toBe(true);

    // Digits are wider in the field than in the chip: the token is fitted, so no wide gap before the ×.
    await search.fill('ask ');
    await page.keyboard.insertText('@kit 202');
    await expect(page.getByRole('option', { name: /^Kit 202 555 0146/ })).toBeVisible();
    await search.press('Enter');
    await expect(chip).toContainText('@Kit 202 555 0146');
    await expect
      .poll(() =>
        chip
          .locator('span')
          .first()
          .evaluate((el) => el.clientWidth - el.scrollWidth),
      )
      .toBeLessThan(10);
    expect(await labelFits()).toBe(true);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Search refines results in the top bar and submits to the dock only on the shortcut', async () => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(owned.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, owned.profileDir);
    await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'ollama' } }));
    await expect
      .poll(() => page.evaluate(() => window.brief.search('Q3 launch sync').then((value) => value.sourceHits.length)), {
        timeout: 45_000,
      })
      .toBeGreaterThan(0);
    const questions = () => {
      const db = new Database(join(owned.profileDir, 'brief.db'), { readonly: true });
      try {
        return (
          db.prepare("SELECT content FROM chat_messages WHERE role='user' ORDER BY created_at").all() as {
            content: string;
          }[]
        ).map((row) => row.content);
      } finally {
        db.close();
      }
    };

    const search = page.getByRole('combobox', { name: 'Search' });
    await search.fill('Q3 launch sync');
    await expect(page.locator('.search-panel--dropdown .search-row').first()).toBeVisible();
    await search.press('Enter');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/search?q=Q3%20launch%20sync');
    await expect(page.locator('.top-bar .search-bar__input')).toHaveValue('Q3 launch sync');
    await expect(page.getByTestId('search-page-input')).toHaveCount(0);
    await expect(page.getByTestId('toggle-ask')).toHaveCount(0);
    await expect(page.locator('.search-panel--dropdown')).toHaveCount(0);
    await expect(page.locator('.search-panel--full .search-row[data-source="gmail"]').first()).toBeVisible();
    expect(questions()).toEqual([]);

    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Assistant', exact: true })).toBeVisible();
    expect(questions()).toEqual([]);
    await search.fill('Q3 launch');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/search?q=Q3%20launch');
    await expect(page.locator('.search-panel--dropdown')).toHaveCount(0);
    expect(questions()).toEqual([]);
    await search.press(shortcut);
    await expect.poll(questions).toEqual(['Q3 launch']);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/search?q=Q3%20launch');

    await search.fill('Q3 launch sync');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/search?q=Q3%20launch%20sync');
    await search.press(shortcut);
    await expect.poll(questions).toEqual(['Q3 launch', 'Q3 launch sync']);
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    expect(questions()).toHaveLength(2);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

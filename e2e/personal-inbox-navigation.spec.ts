/**
 * Inbox navigation on a clone of the contributor's frozen personal fixture (specs/inbox-navigation.md). Opt-in:
 * `BRIEF_PERSONAL_TESTS=1 npx playwright test e2e/personal-inbox-navigation.spec.ts --project=personal`.
 *
 * Each contributor's fixture differs, so the spec names no person, subject or count. It reads what the page shows and
 * compares the page with itself. The routine shifts the fixture's dates, so the default range can be empty: the
 * tests that need rows set `Last 12 months` and skip, with the instruction to build the fixture again, when that
 * range has no row.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { openPersonalClone, type PersonalRun } from './helpers/personalLaunch';

test.describe.configure({ mode: 'serial' });

let run: PersonalRun;
let page: Page;

const RANGE = 'Last 12 months';
const OLD_FIXTURE =
  'The fixture has no Inbox conversation in the last 12 months. Run npm run test:personal:setup to build it again.';

test.beforeAll(async () => {
  test.setTimeout(180_000);
  run = await openPersonalClone();
  page = run.page;
});

test.afterAll(async () => {
  await run?.close();
});

const inbox = (): Locator => page.getByRole('region', { name: 'Inbox items' });
const reader = (): Locator => page.getByRole('region', { name: 'Content reader' });
const dateRange = (): Locator => inbox().getByRole('button', { name: /^Date range:/ });
/**
 * The conversation rows: the list items that have `Done for now`. A list also has group-heading items, which do not.
 * The first button of a row opens its conversation.
 */
const rowButtons = (): Locator =>
  inbox()
    .getByRole('tabpanel')
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Done for now/ }) });
const recordOf = (): string | null => new URL(page.url().replace('#/', '')).searchParams.get('record');
const history = (): Locator => page.getByRole('navigation', { name: 'Navigation history' });
/** The rows that have a Contact link, and so a sender button and the More menu. */
const rowsWithContact = (): Locator =>
  rowButtons().filter({ has: page.getByRole('link', { name: /: open Contact$/ }) });
/** The positions of the rows whose row button is pressed: the row of the open conversation. */
const pressedRows = (): Promise<number[]> =>
  rowButtons().evaluateAll((items) =>
    items.flatMap((item, i) => (item.querySelector('button')?.getAttribute('aria-pressed') === 'true' ? [i] : [])),
  );
/** The Contact name of a row with a Contact link, from the link's name `<name>: open Contact`. */
async function contactName(row: Locator): Promise<string> {
  const label = await row.getByRole('link', { name: /: open Contact$/ }).getAttribute('aria-label');
  return (label ?? '').replace(/: open Contact$/, '');
}
/** Back and Forward use Command with the arrow keys on macOS and Alt elsewhere (src/renderer/src/lib/navigationShortcuts.ts). */
const HISTORY_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Alt';

/** Opens the Inbox with no conversation open and the default filters. */
async function openInbox(): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/inbox';
  });
  await expect(inbox().getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  const clear = inbox().getByRole('button', { name: 'Clear filters' });
  if (await clear.isVisible()) await clear.click();
}

/** Sets the date range of the current view to RANGE; skips the test when the fixture has no row in it. */
async function widenDateRange(): Promise<void> {
  await dateRange().click();
  const dialog = page.getByRole('dialog', { name: 'Inbox date range' });
  await dialog.getByRole('button', { name: RANGE, exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(dateRange()).toHaveText(new RegExp(RANGE));
  await expect
    .poll(
      async () =>
        (await rowButtons().count()) > 0 ||
        (await inbox()
          .getByText(/No conversations/i)
          .count()) > 0,
      {
        timeout: 20_000,
      },
    )
    .toBe(true);
  test.skip((await rowButtons().count()) === 0, OLD_FIXTURE);
}

/** Opens the conversation of the nth row and waits for the reader. */
async function openRow(n: number): Promise<string> {
  await rowButtons().nth(n).getByRole('button').first().click();
  await expect.poll(recordOf, { timeout: 20_000 }).not.toBeNull();
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible({ timeout: 20_000 });
  return recordOf()!;
}

test('the left navigation opens the Inbox', async () => {
  await page.evaluate(() => {
    location.hash = '/';
  });
  await page
    .getByRole('navigation', { name: 'Shared navigation' })
    .getByRole('link', { name: /^Inbox/ })
    .click();
  await expect(page).toHaveURL(/#\/inbox$/);
  await expect(inbox().getByRole('heading', { name: 'Inbox', level: 1 })).toBeVisible();
  await expect(inbox().getByRole('tab', { name: 'Prioritized' })).toHaveAttribute('aria-selected', 'true');
  await expect(reader().getByRole('heading', { name: 'Nothing open' })).toBeVisible();
  // Needs your attention starts open; the two other sections start closed (openspec inbox-attention).
  for (const [name, expanded] of [
    ['Needs your attention', 'true'],
    ['For your information', 'false'],
    ['Muted by rule', 'false'],
  ] as const)
    await expect(
      inbox()
        .getByRole('region', { name })
        .getByRole('button', { name: new RegExp('^' + name) }),
    ).toHaveAttribute('aria-expanded', expanded);
});

test('a wider date range lists conversations and shows Clear filters', async () => {
  await openInbox();
  await widenDateRange();
  await expect(inbox().getByRole('button', { name: 'Clear filters' })).toBeVisible();
  expect(await rowButtons().count()).toBeGreaterThan(0);
});

test('a row opens its conversation in the reader, and Close reader closes it', async () => {
  await openInbox();
  await widenDateRange();
  await openRow(0);
  await expect(page).toHaveURL(/mode=prioritized/);
  await expect(reader().getByRole('heading', { level: 2 }).first()).toBeVisible();
  await expect(reader().getByRole('heading', { name: 'Nothing open' })).toBeHidden();
  await expect.poll(pressedRows).toEqual([0]);

  await reader().getByRole('button', { name: 'Close reader' }).click();
  await expect(reader().getByRole('heading', { name: 'Nothing open' })).toBeVisible();
  expect(recordOf()).toBeNull();
  await expect(dateRange()).toHaveText(new RegExp(RANGE));
  expect(await rowButtons().count()).toBeGreaterThan(0);
  await expect.poll(pressedRows).toEqual([]);
  await expect(rowButtons().first().getByRole('button').first()).toBeFocused();
});

test('Back returns from a Contact to the open conversation, and Forward opens the Contact again', async () => {
  // The links of the left navigation start a new history; a link into a detail page (here a row's Contact) adds to it.
  await openInbox();
  await widenDateRange();
  const record = await openContactFromRow();
  const contact = page.url();

  await history().getByRole('button', { name: /^Back/ }).click();
  await expect(page).toHaveURL(/#\/inbox/);
  await expect.poll(recordOf).toBe(record);
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible();
  await expect(dateRange()).toHaveText(new RegExp(RANGE));

  await history()
    .getByRole('button', { name: /^Forward/ })
    .click();
  await expect(page).toHaveURL(contact);
});

/** Opens the first row with a Contact link, then its Contact; returns the record that was open. */
async function openContactFromRow(): Promise<string | null> {
  test.skip((await rowsWithContact().count()) === 0, 'No Inbox conversation in the range has a Contact link.');
  const row = rowsWithContact().first();
  await row.getByRole('button').first().click();
  await expect.poll(recordOf, { timeout: 20_000 }).not.toBeNull();
  const record = recordOf();
  await row.getByRole('link', { name: /: open Contact$/ }).click();
  await expect(page).toHaveURL(/#\/contact\//);
  return record;
}

test('a second row replaces the open conversation', async () => {
  await openInbox();
  await widenDateRange();
  test.skip((await rowButtons().count()) < 2, 'The fixture has one Inbox conversation in the range.');
  const first = await openRow(0);
  await rowButtons().nth(1).getByRole('button').first().click();
  await expect.poll(recordOf, { timeout: 20_000 }).not.toBe(first);
  expect(recordOf()).not.toBeNull();
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible();
  await expect.poll(pressedRows).toEqual([1]);
});

test('Expand reader hides the list, and Restore split view shows it again', async () => {
  await openInbox();
  await widenDateRange();
  await openRow(0);
  const route = page.url();
  await reader().getByRole('button', { name: 'Expand reader' }).click();
  await expect(inbox().getByRole('tablist', { name: 'Inbox view' })).toBeHidden();
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible();
  expect(page.url()).toBe(route);
  await reader().getByRole('button', { name: 'Restore split view' }).click();
  await expect(inbox().getByRole('tablist', { name: 'Inbox view' })).toBeVisible();
  await expect(dateRange()).toHaveText(new RegExp(RANGE));
});

test('the two views switch, and Prioritized keeps its date range', async () => {
  await openInbox();
  await widenDateRange();
  await inbox().getByRole('tab', { name: 'Standard' }).click();
  await expect(inbox().getByRole('tab', { name: 'Standard' })).toHaveAttribute('aria-selected', 'true');
  await expect(inbox().getByRole('tabpanel', { name: 'Standard' })).toBeVisible();
  // Each view keeps its own date range; the default of Standard is Last 30 days.
  await expect(dateRange()).toHaveText(/Last 30 days/);

  await inbox().getByRole('tab', { name: 'Prioritized' }).click();
  await expect(inbox().getByRole('tab', { name: 'Prioritized' })).toHaveAttribute('aria-selected', 'true');
  await expect(dateRange()).toHaveText(new RegExp(RANGE));
});

test('a section heading closes and opens its list', async () => {
  await openInbox();
  await widenDateRange();
  const section = inbox().getByRole('region', { name: 'Needs your attention' });
  const toggle = section.getByRole('button', { name: /^Needs your attention/ });
  const list = section.getByRole('list', { name: 'Needs your attention conversations' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toBeHidden();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(list).toBeVisible();

  const info = inbox().getByRole('region', { name: 'For your information' });
  const infoToggle = info.getByRole('button', { name: /^For your information/ });
  await infoToggle.click();
  await expect(infoToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(info.getByRole('list', { name: 'For your information conversations' })).toBeVisible();
});

test('the sources dialog opens, and Escape closes it without a route change', async () => {
  await openInbox();
  const before = page.url();
  const sources = inbox().getByRole('button', { name: /^Sources:/ });
  await sources.click();
  const dialog = page.getByRole('dialog', { name: 'Inbox sources' });
  await expect(dialog).toBeVisible();
  // The card also opens while the pointer is over its button; put the pointer and the focus in the card first.
  await dialog.hover();
  await dialog.focus();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(page.url()).toBe(before);
  await expect(sources).toBeFocused();
});

test('Clear filters removes a filter and the date range', async () => {
  await openInbox();
  const initial = (await dateRange().textContent())!.trim();
  await widenDateRange();
  const unread = inbox().getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Unread' });
  await unread.click();
  await expect(unread).toHaveAttribute('aria-pressed', 'true');
  await inbox().getByRole('button', { name: 'Clear filters' }).click();
  await expect(unread).not.toHaveAttribute('aria-pressed', 'true');
  await expect(dateRange()).toHaveText(initial);
  await expect(inbox().getByRole('button', { name: 'Clear filters' })).toBeHidden();
});

test('the sender card opens with Enter, and Escape closes it and returns the focus', async () => {
  await openInbox();
  await widenDateRange();
  test.skip((await rowsWithContact().count()) === 0, 'No Inbox conversation in the range has a Contact link.');
  const row = rowsWithContact().first();
  const name = await contactName(row);
  const sender = row.getByRole('button', { name, exact: true });
  const card = page.getByRole('dialog', { name, exact: true });
  const level = (): Promise<string[]> =>
    card
      .getByRole('button', { name: /^(Always|By priority|Never)$/ })
      .evaluateAll((buttons) =>
        buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent ?? ''),
      );
  const route = page.url();

  await page.mouse.move(0, 0);
  await sender.focus();
  await page.keyboard.press('Enter');
  await expect(card).toBeVisible();
  // The card loads the Contact's level after it opens; one level is selected once it has loaded.
  await expect.poll(level).toHaveLength(1);
  const chosen = await level();
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
  await expect(sender).toBeFocused();
  expect(page.url()).toBe(route);

  // No attention setting changed: the card shows the same level when it opens again.
  await page.keyboard.press('Enter');
  await expect(card).toBeVisible();
  await expect.poll(level).toEqual(chosen);
  await page.keyboard.press('Escape');
  await expect(card).toBeHidden();
});

test('the sender card opens under the pointer and closes when the pointer leaves', async () => {
  await openInbox();
  await widenDateRange();
  test.skip((await rowsWithContact().count()) === 0, 'No Inbox conversation in the range has a Contact link.');
  const row = rowsWithContact().first();
  const name = await contactName(row);
  const card = page.getByRole('dialog', { name, exact: true });
  const route = page.url();

  await row.getByRole('button', { name, exact: true }).hover();
  await expect(card).toBeVisible();
  expect(await pressedRows()).toEqual([]);
  expect(page.url()).toBe(route);

  await page.mouse.move(0, 0);
  await expect(card).toBeHidden();
});

test('View Contact in the More menu opens the Contact, and Back returns to the conversation', async () => {
  await openInbox();
  await widenDateRange();
  test.skip((await rowsWithContact().count()) === 0, 'No Inbox conversation in the range has a Contact link.');
  const row = rowsWithContact().first();
  await row.getByRole('button').first().click();
  await expect.poll(recordOf, { timeout: 20_000 }).not.toBeNull();
  const record = recordOf();

  // More shows on the row under the pointer and on the current row.
  await row.getByRole('button').first().hover();
  await row.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('menuitem', { name: /View Contact/ }).click();
  await expect(page).toHaveURL(/#\/contact\//);

  await history().getByRole('button', { name: /^Back/ }).click();
  await expect(page).toHaveURL(/#\/inbox/);
  await expect.poll(recordOf).toBe(record);
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible();
});

test('the history keys go back to the conversation and forward to the Contact', async () => {
  await openInbox();
  await widenDateRange();
  const record = await openContactFromRow();
  const contact = page.url();

  await page.keyboard.press(`${HISTORY_MODIFIER}+ArrowLeft`);
  await expect(page).toHaveURL(/#\/inbox/);
  await expect.poll(recordOf).toBe(record);
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible();

  await page.keyboard.press(`${HISTORY_MODIFIER}+ArrowRight`);
  await expect(page).toHaveURL(contact);
});

test('the More menu opens with Enter, and Escape returns the focus to More', async () => {
  await openInbox();
  await widenDateRange();
  test.skip((await rowsWithContact().count()) === 0, 'No Inbox conversation in the range has a Contact link.');
  const row = rowsWithContact().first();
  const route = page.url();

  await row.getByRole('button').first().hover();
  const more = row.getByRole('button', { name: /^More for / });
  await more.focus();
  await page.mouse.move(0, 0);
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  for (const item of ['View Contact', 'Mark as unread', 'Mute conversation'])
    await expect(menu.getByRole('menuitem', { name: new RegExp(item) })).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  expect(page.url()).toBe(route);
});

test('Enter on a focused row opens its conversation', async () => {
  await openInbox();
  await widenDateRange();
  await rowButtons().first().getByRole('button').first().focus();
  await page.keyboard.press('Enter');
  await expect.poll(recordOf, { timeout: 20_000 }).not.toBeNull();
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible();
});

// Last: a reload starts the app's history again.
test('a reload keeps the open conversation and starts a new history', async () => {
  await openInbox();
  await widenDateRange();
  const record = await openRow(0);

  await page.reload();
  await page.waitForFunction(() => !!(window as unknown as { brief?: unknown }).brief);
  await expect.poll(recordOf).toBe(record);
  await expect(reader().getByRole('button', { name: 'Close reader' })).toBeVisible({ timeout: 20_000 });
  await expect(history().getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
  await expect(history().getByRole('button', { name: 'Forward', exact: true })).toBeDisabled();
});

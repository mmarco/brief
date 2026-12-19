/**
 * restructure-people-three-tabs end to end, on an owned temporary profile: People has the Review, Attention rules and
 * All contacts tabs; the board is the one place that changes a level; Manage attention shows a temporary record and
 * saves nothing until the user decides. The Gmail fixture (BRIEF_GMAIL_FIXTURE=1) supplies held mail dated relative to
 * now from senders that have no verified card, so they are Unknown senders. Contacts, Groups and choices are seeded
 * through the app's own requests.
 *
 * The captures for openspec/changes/restructure-people-three-tabs/fidelity.md go to
 * .superpowers/visual-checks/people-three-tabs/.
 */
import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, clearFixtureMailbox, defaultSixGmailMessages } from './helpers/gmailFixtureMail';
import { createTestProfile } from './helpers/profileOwnership';

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

const CAPTURES = resolve('.superpowers/visual-checks/people-three-tabs');
export async function capture(page: Page, name: string): Promise<void> {
  mkdirSync(CAPTURES, { recursive: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 1040 });
  await page.screenshot({ path: join(CAPTURES, `${name}.png`), fullPage: true });
}

export interface Seed {
  family: string;
  bookClub: string;
  vendors: string;
  ana: string;
  helena: string;
  sam: string;
  jonas: string;
  tom: string;
  olivia: string;
}

/** Groups Family (Always), Book club (By priority) and Vendors (Never), one Favorite and one personal Never choice. */
export async function seed(page: Page): Promise<Seed> {
  await expect
    .poll(
      () =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((a) => a.source === 'gmail')?.count),
      { timeout: 60_000 },
    )
    .toBe(6);
  return page.evaluate(async () => {
    const person = async (name: string, email: string) =>
      (await window.brief.createContact({ name, identities: [{ kind: 'email', value: email, placement: 'move' }] }))
        .contactId;
    const ana = await person('Ana Lima', 'ana.lima@example.test');
    const helena = await person('Helena Lima', 'helena.lima@example.test');
    const sam = await person('Sam Okafor', 'sam.okafor@example.test');
    const jonas = await person('Jonas Berg', 'jonas.berg@example.test');
    const tom = await person('Tom Keller', 'tom.keller@example.test');
    const olivia = await person('Olivia Park', 'olivia.park@example.test');
    const family = await window.brief.createContactGroup('Family', 'forward');
    const bookClub = await window.brief.createContactGroup('Book club', 'usual');
    const vendors = await window.brief.createContactGroup('Vendors', 'quiet');
    for (const id of [ana, helena, sam]) await window.brief.addContactToGroup(family.id, id);
    for (const id of [jonas, tom]) await window.brief.addContactToGroup(bookClub.id, id);
    await window.brief.setContactAttention(tom, 'never');
    await window.brief.setMessageAttention('broadcasts', 'all', 'never');
    return { family: family.id, bookClub: bookClub.id, vendors: vendors.id, ana, helena, sam, jonas, tom, olivia };
  });
}

test('People starts on All contacts, followed by Review and Attention rules', async () => {
  test.setTimeout(240_000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 1040 });
    const running = app;
    await connectGoogleFixture(running, page, profile.profileDir, undefined, {
      beforeSignIn: async () => {
        await clearFixtureMailbox(running);
        await addGmailMessages(running, defaultSixGmailMessages());
      },
    });
    const made = await seed(page);
    expect(made.family).toBeTruthy();

    // Checklist item H: the header and the three tabs, in order.
    await go(page, '/contacts?view=all');
    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
    const tabs = page.getByRole('tablist', { name: 'People sections' }).getByRole('tab');
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(0)).toHaveText('All contacts');
    await expect(tabs.nth(1)).toHaveText(/^Review/);
    await expect(tabs.nth(2)).toHaveText('Attention rules');
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('people-dek')).toContainText(/\d+ (person|people) and \d+ services?/);
    await expect(page.getByTestId('people-identities')).toBeVisible();
    await expect(page.getByTestId('people-new-contact')).toBeVisible();

    // The sidebar People count is the Review tab count: the fixture's Unknown direct senders. Navigation starts as the
    // icon rail, which shows no People count; the wide sidebar does (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    const badge = page.getByTestId('sidebar-people-review');
    await expect(badge).toBeVisible();
    const waiting = (await badge.locator('[aria-hidden="true"]').innerText()).trim();
    await expect(page.getByTestId('people-review-count')).toHaveText(waiting);

    // Ordinary entry returns to All contacts even with pending reviews.
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('people-dek')).toContainText(/decisions? waits? for you/);
    await page.getByRole('link', { name: /^People/ }).click();
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    // The tab it chose is written into the address, so Back returns to the same tab.
    await expect(page).toHaveURL(/#\/contacts\?view=all$/);

    // The earlier addresses open their tabs, and Back returns to the page before them.
    await go(page, '/contacts?view=all');
    await go(page, '/attention-rules');
    await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(/#\/contacts\?view=attention$/);
    await page.goBack();
    await expect(page).toHaveURL(/#\/contacts\?view=all$/);
    await go(page, '/attention-rules?tab=messages');
    await expect(page).toHaveURL(/view=attention&rules=messages/);
    await go(page, '/contacts/groups');
    await expect(page).toHaveURL(/view=all&list=groups/);
    await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
    await go(page, '/contacts?view=favorites');
    await expect(page).toHaveURL(/view=all&group=favorites/);

    // P4 · All contacts › People.
    await go(page, '/contacts?view=all');
    // The page's list: the wide sidebar's Favorites and recent group has the same test ID (#288).
    const list = page.getByTestId('people-list-page').getByTestId('people-list');
    await expect(page.getByTestId('people-list-toggle')).toBeVisible();
    await expect(page.getByPlaceholder('Find someone by name, role or address')).toBeVisible();
    await expect(page.getByTestId('people-group-picker')).toContainText('All groups');
    await expect(page.getByTestId('people-order')).toContainText('A–Z');
    const columns = page.getByTestId('people-columns');
    await expect(columns).toContainText(/\d+ people/i);
    await expect(columns).toContainText('Attention');
    await expect(columns).toContainText('Last');
    const row = (id: string) => list.locator(`[data-row-id="${id}"]`);
    await expect(row(made.ana)).toContainText('Ana Lima');
    await expect(row(made.ana)).toContainText('Family');
    await expect(row(made.ana).getByTestId('people-attention-cell')).toHaveText('Always · from Family');
    await expect(row(made.olivia)).toContainText('No group');
    await expect(row(made.olivia).getByTestId('people-attention-cell')).toHaveText('By priority · from Everyone else');
    await expect(row(made.tom).getByTestId('people-attention-cell')).toHaveText('Never · set for Tom');
    await expect(row(made.tom).locator('.brief-people__attention--explicit')).toHaveCount(1);
    // The list shows levels and changes none: the only row control is Manage attention, on hover and on focus.
    // (The attention cell is a button only so that its tooltip opens on keyboard focus; it changes nothing.)
    await expect(row(made.olivia).getByRole('button')).toHaveCount(1);
    const manage = row(made.olivia).getByTestId('people-manage-attention');
    await page.mouse.move(0, 0);
    await expect(manage).toHaveCSS('opacity', '0');
    await row(made.olivia).hover();
    await expect(manage).toHaveCSS('opacity', '1');
    await page.mouse.move(0, 0);
    await manage.focus();
    await expect(manage).toHaveCSS('opacity', '1');
    await expect(page.getByTestId('page-label')).toContainText('Page 1 of 1');
    await row(made.olivia).hover();
    await capture(page, 'p4-all-contacts-people');

    // P9 · the attention source tooltip on an attention cell, by pointer and by keyboard.
    const tomCell = row(made.tom).getByTestId('people-attention-cell').getByRole('button');
    await tomCell.hover();
    const tip = page.getByTestId('attention-source-tooltip');
    await expect(tip).toContainText('Never');
    await expect(tip.locator('li')).toHaveText([/^Set for TomNever/, /^Book clubBy priority$/]);
    await expect(tip.locator('li[data-decides="true"]')).toHaveText(/^Set for TomNever/);
    await expect(tip).toContainText('A choice for one person comes first.');
    await expect(row(made.tom).getByTestId('people-manage-attention')).toHaveCSS('opacity', '1');
    await capture(page, 'p9-tooltip-level');
    // The tooltip closes on the pointer's next move away: one jump leaves the trigger, a second move confirms it.
    await page.getByRole('heading', { level: 1, name: 'People' }).hover();
    await page.mouse.move(20, 20, { steps: 4 });
    await expect(tip).toHaveCount(0);
    const oliviaCell = row(made.olivia).getByTestId('people-attention-cell').getByRole('button');
    await oliviaCell.focus();
    await expect(tip.locator('li')).toHaveText([/^Everyone elseBy priority/]);
    await expect(tip).not.toContainText('comes first');
    await expect(oliviaCell).toHaveAttribute('aria-describedby', /.+/);
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);
    await expect(oliviaCell).toBeFocused();

    // The Group picker: All groups, Favorites, each Group, No group and Unknown senders.
    await page.getByTestId('people-group-picker').click();
    const choices = page.getByRole('menuitemradio');
    await expect(choices.first()).toContainText('All groups');
    await expect(choices.nth(1)).toContainText('Favorites');
    await expect(choices.filter({ hasText: /^Family/ })).toHaveCount(1);
    await expect(choices.filter({ hasText: /^No group/ })).toHaveCount(1);
    await choices.filter({ hasText: 'Unknown senders' }).click();
    await expect(page).toHaveURL(/group=unknown/);
    await expect(list.locator('[data-row-id]').first()).toContainText('Unknown sender');
    await expect(list).not.toContainText('Ana Lima');
    // The empty Favorites scope explains itself and offers All groups.
    await go(page, '/contacts?view=all&group=favorites');
    await expect(page.getByTestId('people-favorites-empty')).toContainText('You have no favorites yet');
    await page.getByTestId('people-favorites-empty').getByRole('button', { name: 'All groups' }).click();
    await expect(row(made.ana)).toBeVisible();
    // Recent first is the second order.
    await page.getByTestId('people-order').click();
    await page.getByRole('menuitemradio', { name: 'Recent first' }).click();
    await expect(page).toHaveURL(/order=recent/);
    await expect(row(made.ana)).toBeVisible();
    // Manage attention opens the board on that person.
    await go(page, '/contacts?view=all');
    await row(made.olivia).hover();
    await row(made.olivia).getByTestId('people-manage-attention').click();
    await expect(page).toHaveURL(new RegExp(`view=attention&focus=contact%3A${made.olivia}`));
    await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');

    // P5 · All contacts › Groups.
    await go(page, '/contacts?view=all');
    await page.getByTestId('people-list-toggle').getByRole('button', { name: 'Groups' }).click();
    await expect(page).toHaveURL(/view=all&list=groups/);
    const groups = page.getByTestId('people-groups-list');
    await expect(page.getByPlaceholder('Find a group')).toBeVisible();
    await expect(page.getByText('A group collects people.')).toBeVisible();
    await expect(page.getByTestId('people-groups-columns')).toContainText(/3 groups and 4 built in/i);
    await expect(page.getByTestId('people-groups-columns')).toContainText('Attention');
    const groupRow = (id: string) => groups.locator(`[data-group-row="${id}"]`);
    await expect(groupRow(made.family)).toContainText('Family');
    await expect(groupRow(made.family)).toContainText('3 people · your group');
    await expect(groupRow(made.family).getByTestId('group-attention')).toHaveText('Always');
    await expect(groupRow(made.bookClub).getByTestId('group-attention')).toHaveText(
      'By priority · 1 person handled differently',
    );
    // The list shows levels and changes none.
    for (const level of ['Always', 'By priority', 'Never'])
      await expect(groups.getByRole('button', { name: level, exact: true })).toHaveCount(0);
    // Built in: Favorites, Everyone else, Unknown senders with its Review link, Services.
    const builtIn = page.getByTestId('people-groups-built-in');
    for (const name of ['Favorites', 'Everyone else', 'Unknown senders', 'Services'])
      await expect(builtIn).toContainText(name);
    await expect(builtIn.getByRole('link', { name: /^Review \d+/ })).toHaveAttribute('href', /view=review/);
    // An open Group lists members with their relationship and personal choice, and its membership controls.
    await groupRow(made.bookClub).getByRole('button', { name: 'Show Book club members' }).click();
    await expect(groupRow(made.bookClub)).toContainText('Tom Keller');
    await expect(groupRow(made.bookClub)).toContainText('Never, set for Tom');
    await groupRow(made.family).getByRole('button', { name: 'Show Family members' }).click();
    for (const name of ['Ana Lima', 'Helena Lima', 'Sam Okafor'])
      await expect(groupRow(made.family)).toContainText(name);
    await expect(groupRow(made.family).getByRole('button', { name: /^Remove .* from Family$/ })).toHaveCount(3);
    await expect(groupRow(made.family).getByPlaceholder('Add a person to Family')).toBeVisible();
    await expect(groupRow(made.family).getByRole('button', { name: 'Rename' })).toBeVisible();
    await expect(groupRow(made.family).getByRole('button', { name: 'Delete group' })).toBeVisible();
    // Manage attention opens the board on the Group.
    await groupRow(made.vendors).hover();
    await expect(groupRow(made.vendors).getByRole('link', { name: 'Manage attention' })).toHaveAttribute(
      'href',
      new RegExp(`focus=group%3A${made.vendors}`),
    );
    await capture(page, 'p5-all-contacts-groups');

    // Create, refuse a duplicate, add and remove a member, rename, and delete with a confirmation.
    await page.getByRole('button', { name: 'New group' }).click();
    await page.getByTestId('groups-new-name').fill('Close family');
    await page.getByTestId('groups-new-name').press('Enter');
    const close = groups.locator('[data-group-row]').filter({ hasText: 'Close family' });
    await expect(close).toContainText('0 people · your group');
    await page.getByRole('button', { name: 'New group' }).click();
    await page.getByTestId('groups-new-name').fill('close family');
    await page.getByTestId('groups-new-name').press('Enter');
    await expect(page.getByTestId('people-groups-error')).toContainText(/exists/i);
    await expect(groups.locator('[data-group-row]').filter({ hasText: /close family/i })).toHaveCount(1);
    await close.getByRole('button', { name: 'Show Close family members' }).click();
    await close.getByPlaceholder('Add a person to Close family').fill('Olivia');
    await close.getByRole('option', { name: /Olivia Park/ }).click();
    await expect(close).toContainText('1 person · your group');
    await expect(close.getByRole('button', { name: 'Remove Olivia Park from Close family' })).toBeVisible();
    await close.getByRole('button', { name: 'Remove Olivia Park from Close family' }).click();
    await expect(close).toContainText('0 people · your group');
    await close.getByRole('button', { name: 'Rename' }).click();
    await close.getByLabel('Group name').fill('Inner circle');
    await close.getByLabel('Group name').press('Enter');
    const inner = groups.locator('[data-group-row]').filter({ hasText: 'Inner circle' });
    await expect(inner).toHaveCount(1);
    await inner.getByRole('button', { name: 'Delete group' }).click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('Delete Inner circle?');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(inner).toHaveCount(1);
    await inner.getByRole('button', { name: 'Delete group' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete group' }).click();
    await expect(inner).toHaveCount(0);
    await expect(groupRow(made.family)).toContainText('3 people · your group');

    // P2 · Attention rules › People and groups.
    await go(page, '/contacts?view=attention');
    const board = page.getByTestId('attention-board');
    const rulesToggle = page.getByTestId('attention-rules-toggle');
    await expect(rulesToggle.getByRole('button', { name: 'People and groups' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(rulesToggle.getByRole('button', { name: 'Message types' })).toBeVisible();
    await expect(board.getByPlaceholder('Find a person or group')).toBeVisible();
    await expect(board).toContainText('Every person lands in one column.');
    const column = (level: string) => board.locator(`[data-board-column="${level}"]`);
    for (const [level, title] of [
      ['always', 'Always'],
      ['priorities', 'By priority'],
      ['never', 'Never'],
    ] as const) {
      await expect(column(level).getByRole('heading', { level: 2 })).toHaveText(title);
      await expect(column(level).getByTestId('board-column-count')).toHaveText(/\d+ (person|people)/);
    }
    const card = (id: string) => board.locator(`[data-board-card="${id}"]`);
    await expect(column('always').locator('[data-board-card]').first()).toContainText('Favorites');
    await expect(column('always').locator(`[data-board-card="${made.family}"]`)).toHaveCount(1);
    await expect(column('priorities').locator('[data-board-card]').first()).toContainText('Everyone else you know');
    await expect(column('priorities').locator(`[data-board-card="${made.bookClub}"]`)).toHaveCount(1);
    await expect(column('never').locator(`[data-board-card="${made.vendors}"]`)).toHaveCount(1);
    await expect(column('never')).toContainText('Unknown');
    await expect(column('never')).toContainText('Services');
    await expect(card(made.family)).not.toContainText('your group');
    await expect(card('unknown').getByRole('link', { name: /^Review \d+/ })).toHaveAttribute('href', /view=review/);
    await card(made.family).getByRole('button', { name: 'Show Family' }).click();
    for (const name of ['Ana Lima', 'Helena Lima', 'Sam Okafor']) await expect(card(made.family)).toContainText(name);
    await expect(card(made.family).getByRole('button', { name: /^Remove .* from Family$/ })).toHaveCount(3);
    await expect(card(made.family).getByPlaceholder('Add a person')).toBeVisible();
    await expect(card(made.family).getByRole('button', { name: 'Move Family' })).toBeVisible();
    await expect(card(made.family).getByRole('button', { name: 'Rename Family' })).toBeVisible();
    await expect(card(made.family).getByRole('button', { name: 'Delete Family' })).toBeVisible();
    const chosen = (level: string) => board.locator(`[data-chosen-block="${level}"]`);
    const chosenRow = (id: string) => board.locator(`[data-chosen-contact="${id}"]`);
    await expect(chosen('never')).toContainText('Chosen for one person');
    await expect(chosen('never').getByTestId('chosen-count')).toHaveText('1');
    await expect(chosen('never').locator(`[data-chosen-contact="${made.tom}"]`)).toHaveCount(1);
    await expect(chosenRow(made.tom).getByRole('button', { name: 'Move Tom Keller' })).toBeVisible();
    await expect(chosenRow(made.tom).getByRole('button', { name: 'Reset Tom Keller to group' })).toBeVisible();
    await expect(chosen('always')).toHaveCount(0);
    await expect(board.getByPlaceholder('Add a person or group')).toHaveCount(3);
    const rail = page.getByTestId('attention-preview');
    await expect(rail).toContainText('Preview on this week');
    await expect(rail.locator('[data-preview-tile]')).toHaveCount(3);
    await expect(rail.getByTestId('attention-preview-total')).toHaveText(/\d+ messages?/);
    await expect(page.getByText('How Brief decides')).toHaveCount(0);
    await capture(page, 'p2-attention-people-and-groups');

    // P8 · the tooltip on Reset to group shows the level after reset.
    await chosenRow(made.tom).getByRole('button', { name: 'Reset Tom Keller to group' }).hover();
    await expect(tip).toContainText('By priority after reset');
    await expect(tip.locator('li')).toHaveText([/^Book clubBy priority/]);
    await capture(page, 'p8-tooltip-reset');
    await page.getByRole('heading', { level: 1, name: 'People' }).hover();
    await page.mouse.move(20, 20, { steps: 4 });

    // Move a Group with the keyboard, then Undo.
    const notice = page.getByTestId('attention-notice');
    await card(made.vendors).getByRole('button', { name: 'Show Vendors' }).click();
    await card(made.vendors).getByRole('button', { name: 'Move Vendors' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitemradio', { name: 'Always' }).focus();
    await page.keyboard.press('Enter');
    await expect(column('always').locator(`[data-board-card="${made.vendors}"]`)).toHaveCount(1);
    await expect(notice).toContainText('Vendors is moved to Always.');
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(column('never').locator(`[data-board-card="${made.vendors}"]`)).toHaveCount(1);
    await expect(notice).toContainText('Undone.');
    // Reset to group, then Undo.
    await chosenRow(made.tom).getByRole('button', { name: 'Reset Tom Keller to group' }).click();
    await expect(chosen('never')).toHaveCount(0);
    await expect(notice).toContainText('Tom Keller follows the group rules again.');
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(chosen('never').locator(`[data-chosen-contact="${made.tom}"]`)).toHaveCount(1);
    // Add a person to a column: a personal choice at that level.
    await column('always').getByPlaceholder('Add a person or group').fill('Olivia');
    await column('always')
      .getByRole('option', { name: /Olivia Park/ })
      .click();
    await expect(chosen('always').locator(`[data-chosen-contact="${made.olivia}"]`)).toHaveCount(1);
    await expect(notice).toContainText('Olivia Park is set to Always.');
    // Undo never overwrites a newer value: the person changed elsewhere after the move.
    await page.evaluate((id) => window.brief.setContactAttention(id, 'never'), made.olivia);
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(notice).toContainText('changed after that');
    await expect(chosen('never').locator(`[data-chosen-contact="${made.olivia}"]`)).toHaveCount(1);
    await page.evaluate((id) => window.brief.setContactAttention(id, null), made.olivia);
    await expect(chosenRow(made.olivia)).toHaveCount(0);
    // Add a Group to a column moves the Group; Undo puts it back.
    await column('never').getByPlaceholder('Add a person or group').fill('Book');
    await column('never').getByRole('option', { name: 'Book club' }).click();
    await expect(column('never').locator(`[data-board-card="${made.bookClub}"]`)).toHaveCount(1);
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(column('priorities').locator(`[data-board-card="${made.bookClub}"]`)).toHaveCount(1);
    // Members on a card: remove and add.
    await card(made.family).getByRole('button', { name: 'Remove Sam Okafor from Family' }).click();
    await expect(card(made.family).getByRole('button', { name: /^Remove .* from Family$/ })).toHaveCount(2);
    await card(made.family).getByPlaceholder('Add a person').fill('Sam');
    await card(made.family)
      .getByRole('option', { name: /Sam Okafor/ })
      .click();
    await expect(card(made.family).getByRole('button', { name: /^Remove .* from Family$/ })).toHaveCount(3);
    // A built-in card moves too, and the preview shows the messages that changed section.
    await card('unknown').getByRole('button', { name: 'Show Unknown' }).click();
    await card('unknown').getByRole('button', { name: 'Move Unknown' }).click();
    await page.getByRole('menuitemradio', { name: 'Always' }).click();
    await expect(column('always').locator('[data-board-card="unknown"]')).toHaveCount(1);
    await expect(notice).toContainText(
      /Unknown is moved to Always\. \d+ messages? from this week (moved to|changed section)/,
    );
    await expect(rail.locator('.brief-preview__row--changed').first()).toContainText('Was Muted');
    await capture(page, 'p7-flow-after-decision');
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(column('never').locator('[data-board-card="unknown"]')).toHaveCount(1);
    await expect(rail.locator('.brief-preview__row--changed')).toHaveCount(0);

    // P6 · Manage attention shows a temporary record in the current column and saves nothing.
    const choiceKind = (id: string) =>
      page.evaluate(async (contactId) => {
        const sources = await window.brief.contactAttentionSources(contactId);
        return sources ? `${sources.rows[0]!.source.kind}:${sources.level}` : 'missing';
      }, id);
    const manageFromList = async (id: string) => {
      await go(page, '/contacts?view=all');
      await row(id).hover();
      await row(id).getByTestId('people-manage-attention').click();
    };
    await manageFromList(made.olivia);
    const temp = page.getByTestId('temporary-record');
    await expect(column('priorities').getByTestId('temporary-record')).toContainText('Olivia Park');
    await expect(temp).toContainText('Not saved yet');
    await expect(temp.getByRole('button', { name: 'Always' })).toBeVisible();
    await expect(temp.getByRole('button', { name: 'Never' })).toBeVisible();
    await expect(temp.getByRole('button', { name: 'Keep at By priority' })).toBeVisible();
    await expect(temp.getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(notice).toContainText('Olivia Park is shown in the current column. Nothing is saved yet.');
    await expect(notice.getByRole('link', { name: 'Back to All contacts' })).toBeVisible();
    expect(await choiceKind(made.olivia)).toBe('everyone:priorities');
    await capture(page, 'p6-flow-temporary-record');
    // The record follows the current column when a default moves, and stays not saved.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ everyone: 'forward' }));
    await expect(column('always').getByTestId('temporary-record')).toContainText('Not saved yet');
    await page.evaluate(() => window.brief.setContactLevelDefaults({ everyone: 'usual' }));
    await expect(column('priorities').getByTestId('temporary-record')).toBeVisible();
    expect(await choiceKind(made.olivia)).toBe('everyone:priorities');
    // A Group move while the record shows keeps its own notice and Undo; the record stays not saved.
    await card(made.vendors).getByRole('button', { name: 'Show Vendors' }).click();
    await card(made.vendors).getByRole('button', { name: 'Move Vendors' }).click();
    await page.getByRole('menuitemradio', { name: 'Always' }).click();
    await expect(column('always').locator(`[data-board-card="${made.vendors}"]`)).toHaveCount(1);
    await expect(notice).toContainText('Vendors is moved to Always.');
    await expect(temp).toContainText('Not saved yet');
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(column('never').locator(`[data-board-card="${made.vendors}"]`)).toHaveCount(1);
    // A level button saves a personal choice; the record becomes a normal, highlighted row.
    await temp.getByRole('button', { name: 'Never' }).click();
    await expect(temp).toHaveCount(0);
    await expect(chosenRow(made.olivia)).toHaveAttribute('data-highlight', 'true');
    await expect(chosen('never').locator(`[data-chosen-contact="${made.olivia}"]`)).toHaveCount(1);
    await expect(notice).toContainText('Olivia Park is set to Never.');
    await expect(notice.getByRole('link', { name: 'Back to All contacts' })).toBeVisible();
    await expect(page).not.toHaveURL(/focus=/);
    expect(await choiceKind(made.olivia)).toBe('personal:never');
    // Keep stores the current level as a personal choice.
    await manageFromList(made.helena);
    await temp.getByRole('button', { name: 'Keep at Always' }).click();
    await expect(chosenRow(made.helena)).toHaveAttribute('data-highlight', 'true');
    expect(await choiceKind(made.helena)).toBe('personal:always');
    // Close and Back leave nothing saved.
    await manageFromList(made.ana);
    await expect(temp).toContainText('Ana Lima');
    await temp.getByRole('button', { name: 'Close' }).click();
    await expect(temp).toHaveCount(0);
    expect(await choiceKind(made.ana)).toBe('group:always');
    await manageFromList(made.sam);
    await expect(temp).toContainText('Sam Okafor');
    await notice.getByRole('link', { name: 'Back to All contacts' }).click();
    await expect(page).toHaveURL(/view=all/);
    expect(await choiceKind(made.sam)).toBe('group:always');
    // A person with a personal choice: the existing row is highlighted, with no temporary record.
    await manageFromList(made.tom);
    await expect(chosenRow(made.tom)).toHaveAttribute('data-highlight', 'true');
    await expect(temp).toHaveCount(0);
    // A person who is gone: a notice, no record.
    await go(page, '/contacts?view=attention&focus=contact:not-a-contact');
    await expect(notice).toContainText('That person is no longer in People.');
    await expect(temp).toHaveCount(0);
    // A Group: its card opens, highlighted.
    await go(page, `/contacts?view=attention&focus=group:${made.bookClub}`);
    await expect(card(made.bookClub)).toHaveAttribute('data-highlight', 'true');
    await expect(card(made.bookClub)).toContainText('Jonas Berg');
    // The board search opens a Group card or shows a person as a temporary record.
    await go(page, '/contacts?view=attention');
    await board.getByPlaceholder('Find a person or group').fill('Ana');
    await board
      .locator('.brief-board__search')
      .getByRole('option', { name: /Ana Lima/ })
      .click();
    await expect(temp).toContainText('Ana Lima');
    await temp.getByRole('button', { name: 'Close' }).click();
    // Compact width: the columns stack and every control keeps its label.
    await page.setViewportSize({ width: 760, height: 1000 });
    const boxes = await Promise.all(['always', 'priorities', 'never'].map((level) => column(level).boundingBox()));
    expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
    expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
    await expect(chosenRow(made.tom).getByRole('button', { name: 'Move Tom Keller' })).toContainText('Move');
    await page.setViewportSize({ width: 1440, height: 1040 });

    // P3 · Attention rules › Message types.
    await rulesToggle.getByRole('button', { name: 'Message types' }).click();
    await expect(page).toHaveURL(/view=attention&rules=messages/);
    await expect(rulesToggle.getByRole('button', { name: 'Message types' })).toHaveAttribute('aria-pressed', 'true');
    const types = page.getByTestId('message-type-board');
    await expect(types).toContainText('Every kind of message lands in one column.');
    const typeColumn = (level: string) => types.locator(`[data-board-column="${level}"]`);
    const typeCard = (type: string) => types.locator(`[data-message-card="${type}"]`);
    for (const level of ['always', 'priorities', 'never']) {
      await expect(typeColumn(level).getByTestId('board-column-count')).toHaveText('2 kinds');
      await expect(typeColumn(level).locator('[data-message-card]')).toHaveCount(2);
    }
    for (const [type, name] of [
      ['direct', 'Direct messages'],
      ['mentions', 'Mentions of you'],
      ['replies', 'Replies in your threads'],
      ['group', 'Group conversations'],
      ['cc', 'Cc on email'],
      ['broadcasts', 'Broadcasts'],
    ] as const)
      await expect(typeCard(type)).toContainText(name);
    await expect(typeCard('cc')).toContainText('Gmail, Apple Mail and Outlook');
    await expect(page.getByTestId('attention-preview')).toContainText('Preview on this week');
    // Conversation rules stay reachable, closed at first.
    const conversationRules = page.getByTestId('conversation-rules-toggle');
    await expect(conversationRules).toHaveAttribute('aria-expanded', 'false');
    // One source gets its own level and shows under that level.
    await typeCard('broadcasts').getByRole('button', { name: 'Show Broadcasts' }).click();
    await typeCard('broadcasts').getByRole('button', { name: 'One source for Broadcasts' }).click();
    await page.getByRole('menuitem', { name: 'Slack: By priority' }).click();
    await expect(typeCard('broadcasts').getByTestId('message-differs')).toHaveText('1 source differs');
    const sourceBlock = types.locator('[data-chosen-source-block="priorities"]');
    await expect(sourceBlock).toContainText('Chosen for one source');
    await expect(sourceBlock).toContainText('Broadcasts in Slack');
    await expect(sourceBlock.getByRole('button', { name: 'Move Broadcasts in Slack' })).toBeVisible();
    await expect(notice).toContainText('Broadcasts in Slack is moved to By priority.');
    await capture(page, 'p3-attention-message-types');
    // A source that does not support a type is never offered: Mentions is a Slack fact.
    await typeCard('mentions').getByRole('button', { name: 'Show Mentions of you' }).click();
    await typeCard('mentions').getByRole('button', { name: 'One source for Mentions of you' }).click();
    await expect(page.getByRole('menuitem')).toHaveText([/^Slack:/, /^Slack:/]);
    await page.keyboard.press('Escape');
    // Reset to all sources.
    await sourceBlock.getByRole('button', { name: 'Reset Broadcasts in Slack to all sources' }).click();
    await expect(sourceBlock).toHaveCount(0);
    await expect(typeCard('broadcasts').getByTestId('message-differs')).toHaveCount(0);
    // Move a type, then Undo; an Undo after a newer change is refused.
    await typeCard('cc').getByRole('button', { name: 'Show Cc on email' }).click();
    await typeCard('cc').getByRole('button', { name: 'Move Cc on email' }).click();
    await page.getByRole('menuitemradio', { name: 'By priority' }).click();
    await expect(typeColumn('priorities').locator('[data-message-card="cc"]')).toHaveCount(1);
    await expect(typeColumn('priorities').getByTestId('board-column-count')).toHaveText('3 kinds');
    await expect(notice).toContainText('Cc on email is moved to By priority.');
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(typeColumn('never').locator('[data-message-card="cc"]')).toHaveCount(1);
    await typeCard('cc').getByRole('button', { name: 'Move Cc on email' }).click();
    await page.getByRole('menuitemradio', { name: 'Always' }).click();
    await expect(typeColumn('always').locator('[data-message-card="cc"]')).toHaveCount(1);
    await page.evaluate(() => window.brief.setMessageAttention('cc', 'all', 'never'));
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(notice).toContainText('changed after that');
    await expect(typeColumn('never').locator('[data-message-card="cc"]')).toHaveCount(1);
    await conversationRules.click();
    await expect(conversationRules).toHaveAttribute('aria-expanded', 'true');

    // More than 50 personal choices at one level: every one stays reachable, and Manage attention finds the last.
    const many = await page.evaluate(async () => {
      const ids: string[] = [];
      for (let i = 0; i < 52; i++) {
        const made = await window.brief.createContact({ name: `Zed Person ${String(i).padStart(2, '0')}` });
        await window.brief.setContactAttention(made.contactId, 'never');
        ids.push(made.contactId);
      }
      return ids;
    });
    await go(page, '/contacts?view=attention');
    const neverRows = chosen('never').locator('[data-chosen-contact]');
    await expect(neverRows).toHaveCount(5);
    await chosen('never')
      .getByRole('button', { name: /^Show all \d+$/ })
      .click();
    await expect(neverRows).toHaveCount(50);
    await chosen('never').getByRole('button', { name: 'Show 50 more' }).click();
    await expect(chosenRow(many[51]!)).toBeVisible();
    await go(page, `/contacts?view=attention&focus=contact:${many[51]!}`);
    await expect(chosenRow(many[51]!)).toHaveAttribute('data-highlight', 'true');

    // P1 · Review: the queue, one decision card and its four answers.
    await go(page, '/contacts?view=review');
    const reviewTab = page.getByTestId('people-review');
    await expect(reviewTab.locator('[data-review-section] h2')).toHaveText([
      'New senders',
      'Possibly the same person',
      'Suggested group',
    ]);
    const newSenders = reviewTab.locator('[data-review-section="new-senders"]');
    await expect(newSenders.getByTestId('review-section-count')).toHaveText('3');
    const reviewCard = page.getByTestId('review-card');
    await expect(reviewCard.getByRole('heading')).toHaveText('Who is anna@example.com?');
    await expect(reviewCard).toContainText('suggests the name Anna Lopez');
    await expect(reviewCard).toContainText('now muted as an unknown sender');
    await expect(page.getByTestId('review-position')).toHaveText('1 of 3');
    await expect(reviewCard.getByRole('link', { name: 'Open conversation' })).toBeVisible();
    await expect(reviewCard.locator('[data-review-answer] strong')).toHaveText([
      'A person I know',
      'Someone I already have',
      'A service, not a person',
      'Nobody I need to hear from',
    ]);
    await expect(reviewCard.locator('kbd')).toHaveText(['A', 'S', 'V', 'M']);
    for (const name of ['Add to People', 'Choose a person…', 'Mark as a service', 'Keep muted'])
      await expect(reviewCard.getByRole('button', { name })).toBeVisible();
    await expect(reviewCard.getByLabel('Contact name')).toHaveValue('Anna Lopez');
    await expect(reviewCard.getByTestId('review-result')).toContainText(
      "Anna's messages will reach you: By priority, from Everyone else.",
    );
    const undoLast = reviewTab.getByRole('button', { name: 'Undo the last decision' });
    await expect(undoLast).toBeDisabled();
    await expect(reviewTab.locator('.brief-review__next')).toContainText('Next:');
    await capture(page, 'p1-review');
    // Keys choose an answer, but never while the user types.
    await page.getByRole('heading', { level: 1, name: 'People' }).click();
    await page.keyboard.press('v');
    await expect(reviewCard.locator('[data-review-answer="service"]')).toHaveAttribute('data-selected', 'true');
    await reviewCard.locator('[data-review-answer="person"] strong').click();
    await reviewCard.getByLabel('Contact name').focus();
    await page.keyboard.type('s');
    await expect(reviewCard.locator('[data-review-answer="person"]')).toHaveAttribute('data-selected', 'true');
    await expect(reviewCard.getByLabel('Contact name')).toHaveValue(/s/);
    // Skip moves on and writes nothing.
    await reviewTab.getByRole('button', { name: 'Skip for now' }).click();
    await expect(reviewCard.getByRole('heading')).toHaveText('Who is bob@icloud.com?');
    await expect(page.getByTestId('review-position')).toHaveText('2 of 3');
    await expect(page.getByTestId('people-review-count')).toHaveText('3');
    // A person I know, with a Group: Known, in the Group, with the Group's level. Then Undo.
    const bobId = (await reviewTab.locator('[aria-current="true"]').getAttribute('data-review-item'))!.slice(8);
    await reviewCard.getByLabel('Group').selectOption({ label: 'Family' });
    await expect(reviewCard.getByTestId('review-result')).toContainText('Always, from Family.');
    await reviewCard.getByRole('button', { name: 'Add to People' }).click();
    const reviewStatus = page.getByTestId('review-status');
    await expect(reviewStatus).toContainText('Bob Chen is in People, in Family.');
    await expect(page.getByTestId('people-review-count')).toHaveText('2');
    expect(await choiceKind(bobId)).toBe('group:always');
    await undoLast.click();
    await expect(reviewStatus).toContainText('Undone');
    await expect(page.getByTestId('people-review-count')).toHaveText('3');
    expect(await choiceKind(bobId)).toBe('unknown:never');
    // Nobody I need to hear from: a personal Never choice, shown on the board with Review again.
    await expect(reviewCard.getByRole('heading')).toHaveText('Who is bob@icloud.com?');
    await reviewCard.getByRole('button', { name: 'Keep muted' }).click();
    await expect(reviewStatus).toContainText('bob@icloud.com stays muted.');
    expect(await choiceKind(bobId)).toBe('personal:never');
    await go(page, '/contacts?view=attention');
    await chosenRow(bobId).getByRole('link', { name: 'Review again' }).click();
    await expect(reviewCard.getByRole('heading')).toHaveText('Who is bob@icloud.com?');
    await expect(reviewCard).toContainText('muted by your choice');
    expect(await choiceKind(bobId)).toBe('personal:never');
    // Keep muted on a sender that is muted already changes nothing, so there is nothing to undo.
    await reviewCard.getByRole('button', { name: 'Keep muted' }).click();
    await expect(reviewStatus).toContainText('bob@icloud.com stays muted.');
    await expect(undoLast).toBeDisabled();
    expect(await choiceKind(bobId)).toBe('personal:never');
    // Someone I already have: the address moves to that person.
    await go(page, '/contacts?view=review');
    await expect(reviewCard.getByRole('heading')).toHaveText('Who is anna@example.com?');
    await reviewCard.getByRole('button', { name: 'Choose a person…' }).click();
    await reviewCard.getByPlaceholder('Find the person').fill('Ana Li');
    await reviewCard.getByRole('option', { name: /Ana Lima/ }).click();
    await reviewCard.getByRole('button', { name: 'Add to Ana Lima' }).click();
    await expect(reviewStatus).toContainText('anna@example.com now belongs to Ana Lima.');
    // A service: the sender leaves the queue. Then the queue is empty.
    await expect(reviewCard.getByRole('heading')).toHaveText('Who is dave@gmail.com?');
    await reviewCard.getByRole('button', { name: 'Mark as a service' }).click();
    await expect(reviewStatus).toContainText('dave@gmail.com is marked as a service.');
    await expect(page.getByTestId('review-empty')).toContainText('No decisions wait for you.', { timeout: 30_000 });
    await expect(page.getByTestId('sidebar-people-review')).toHaveCount(0);
    await expect(page.getByTestId('people-review-count')).toHaveCount(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

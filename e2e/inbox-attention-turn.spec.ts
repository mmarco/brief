/**
 * prioritized-attention-by-turn (task 6.8), compact-inbox-density-and-controls (tasks 7.1, 7.2) and add-inbox-priorities
 * (task 6.2): Needs your attention holds what waits for the user, For your information the rest, and each row has quick
 * actions and a sender card. A waiting row has its Done for now button on line 1, before the date.
 * Actual IPC on an owned fixture profile (the Gmail fixture with the filing corpus, and the Slack fixture for a channel
 * row); never the real profile.
 *
 * The Gmail fixture's senders are Unknown contacts. The Gmail tests set Unknown to Never and make Anna Lopez a
 * Favorite, so only her two direct mails are featured: "Q3 launch sync" (a thread that also holds an earlier message of
 * the user) and "Budget review notes" (unread).
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { launchSlackFixtureForTest } from './helpers/platformLaunch';
import { createTestProfile } from './helpers/profileOwnership';
import { openInboxMore } from './helpers/inbox';
import { openSettings } from './helpers/settings';
import { closeSenderCard, openSenderCard, settledInboxFixtures } from './helpers/inbox';

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

/** The default six fixture messages plus the 36 of the filing corpus. */
const GMAIL_MESSAGES = 42;
const PRIORITIZED = '/inbox?mode=prioritized&source=gmail';

/** An owned profile with the Gmail fixture imported, Unknown on Never and Anna Lopez a Favorite. */
async function openFixture(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_GMAIL_FIXTURE_CORPUS: 'filing',
    BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
    BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
  };
  const sql = (statement: string) => {
    const db = new Database(join(dir, 'brief.db'));
    try {
      return db.prepare(statement).run();
    } finally {
      db.close();
    }
  };
  const count = (statement: string): number => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return (db.prepare(statement).get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  const app = await launchServices(dir, env);
  const close = async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect.poll(() => count('SELECT count(*) n FROM gmail_messages'), { timeout: 60_000 }).toBe(GMAIL_MESSAGES);
    const anna = await page.evaluate(async () => {
      await window.brief.setContactLevelDefaults({ unknown: 'quiet' });
      const { contactId } = await window.brief.createContact({
        name: 'Anna Lopez',
        identities: [{ kind: 'email', value: 'anna@example.com', placement: 'move' }],
      });
      await window.brief.setChatFavorite({ kind: 'contact', contactId }, true);
      return contactId;
    });
    return { app, page, anna, sql, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * A Prioritized section's header text: its name, then `N waiting for you · M messages` or `N conversations · …`. Level
 * 2 only: a priority group's subheader (the Always band after a Done, add-inbox-priorities 6.4) is a level 3 heading.
 */
const header = (page: Page, bucket: 'attention' | 'caught-up' | 'muted'): Locator =>
  page.getByTestId(`inbox-${bucket}-bucket`).getByRole('heading', { level: 2 });
const headingPager = (page: Page, bucket: 'attention' | 'caught-up' | 'muted'): Locator =>
  page.getByTestId(`inbox-${bucket}-bucket`).locator('.brief-inbox__bucket-head').getByTestId('page-controls');
/** The two numbers of a section's summary: conversations (or waiting), then messages. */
async function summary(page: Page, bucket: 'attention' | 'caught-up' | 'muted'): Promise<[number, number]> {
  const text =
    (await page.getByTestId(`inbox-${bucket}-bucket`).locator('.brief-inbox__bucket-summary').textContent()) ?? '';
  const match = /^([\d,]+) (?:waiting for you|conversations?) · ([\d,]+) messages?$/.exec(text.trim());
  if (!match) return [NaN, NaN];
  return [Number(match[1]!.replace(/,/g, '')), Number(match[2]!.replace(/,/g, ''))];
}
const summaryText = (n: number, m: number, bucket: 'attention' | 'caught-up' | 'muted'): string =>
  `${bucket === 'attention' ? `${n} waiting for you` : `${n} ${n === 1 ? 'conversation' : 'conversations'}`} · ${m} ${m === 1 ? 'message' : 'messages'}`;
const row = (page: Page, bucket: 'attention' | 'caught-up' | 'muted', text: string | RegExp): Locator =>
  page.getByTestId(`inbox-${bucket}-list`).locator('.brief-inbox__item', { hasText: text });
/** The sender card's attention setting for `name` (AttentionSetting's segmented group). */
const setting = (card: Locator, name: string): Locator =>
  card.getByRole('group', { name: `Show messages from ${name}` });
/** A point on the list pane's head, off every row: no row is under the pointer. */
const pointerAway = async (page: Page) => {
  const box = await page.getByTestId('inbox-toolbar').boundingBox();
  await page.mouse.move((box?.x ?? 0) + 2, (box?.y ?? 0) + 2);
};

/**
 * Count, in main, every IPC call that loads a record or marks one read: the reader's history and context reads, target
 * resolution and the read-state writes. The sender card reads the Contact only (`brief:getContact`).
 */
async function countRecordReads(
  app: Awaited<ReturnType<typeof launchServices>>,
): Promise<() => Promise<Record<string, number>>> {
  await app.evaluate(({ ipcMain }) => {
    const counts: Record<string, number> = {};
    Object.assign(globalThis, { recordReads: counts });
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
      ._invokeHandlers;
    for (const channel of [...handlers.keys()].filter((name) =>
      /History$|^brief:inspect[A-Z]|^brief:resolveInbox|Read$|^brief:markInbox|^brief:markChat/.test(name),
    )) {
      const original = handlers.get(channel)!;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (...args) => {
        counts[channel] = (counts[channel] ?? 0) + 1;
        return original(...args);
      });
    }
  });
  return () =>
    app.evaluate(() => ({ ...(globalThis as unknown as { recordReads: Record<string, number> }).recordReads }));
}

test('a waiting row: at rest, quick actions, Done and Undo, the sender card, What do these do? and a sender change with Reset', async () => {
  test.setTimeout(240_000);
  const fixture = await openFixture('brief-attention-turn-e2e-');
  try {
    const { app, page, anna } = fixture;
    await go(page, PRIORITIZED);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(2, 2, 'attention')}`,
    );
    await expect(headingPager(page, 'attention').locator('.inbox-pager__range')).toHaveText('1–2 conversations');
    await expect(headingPager(page, 'attention').getByRole('button')).toHaveCount(0);
    for (const bucket of ['attention', 'caught-up', 'muted'] as const) {
      const toggle = header(page, bucket).getByRole('button');
      const title = toggle.locator('.brief-inbox__bucket-title');
      const restingColor = await title.evaluate((node) => getComputedStyle(node).color);
      await toggle.hover();
      await expect(title).toHaveCSS('color', restingColor);
    }
    await expect(page.locator('.brief-inbox__list-scope')).toHaveCount(0);
    // For your information and Muted by rule start collapsed.
    await expect(page.getByTestId('inbox-caught-up-bucket').getByRole('button').first()).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.getByTestId('inbox-muted-bucket').getByRole('button').first()).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    const budget = row(page, 'attention', 'Budget review notes');
    const q3 = row(page, 'attention', 'Q3 launch sync');
    await expect(budget).toHaveCount(1);
    await expect(q3).toHaveCount(1);

    // 1. A row at rest: two lines, no Why control, no reason and no "wrote last" text (compact-inbox-density-and-controls
    // D1, D3); the sender's name is the card's trigger; no quick actions shown.
    await pointerAway(page);
    await expect(budget.getByTestId('inbox-row').locator('.inbox-row__line')).toHaveCount(2);
    await expect(budget).not.toContainText('wrote last');
    await expect(budget.getByTestId('inbox-row-why')).toHaveCount(0);
    await expect(page.getByTestId('inbox-why-panel')).toHaveCount(0);
    await expect(page.getByTestId('inbox-why-reason')).toHaveCount(0);
    const trigger = budget.getByTestId('inbox-row-sender');
    await expect(trigger).toHaveText('Anna Lopez');
    await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // The trigger is a sibling of the record button, never inside it.
    await expect(budget.getByTestId('inbox-row').getByTestId('inbox-row-sender')).toHaveCount(0);
    // At rest More takes no space (unify-inbox-stars D7).
    await expect(budget.getByTestId('inbox-row-more')).toBeHidden();
    await expect(budget.getByTestId('inbox-row')).toHaveClass(/inbox-row--unread/);

    // 2. Done for now (inbox-attention "Pointer on a row"): always shown on line 1, just before the date, beside the
    // record button and never inside it; its name identifies the row and its help says what Done does.
    const doneButton = budget.getByTestId('inbox-row-done');
    const date = budget.locator('.inbox-row__date');
    await expect(doneButton).toBeVisible();
    await expect(budget.getByTestId('inbox-row').getByTestId('inbox-row-done')).toHaveCount(0);
    await expect(doneButton).toHaveAccessibleName(/^Done for now: Anna Lopez/);
    await expect(doneButton).toHaveAccessibleDescription('The conversation leaves the list and counts as done.');
    const doneBox = (await doneButton.boundingBox())!;
    const restDateBox = (await date.boundingBox())!;
    expect(doneBox.x + doneBox.width).toBeLessThanOrEqual(restDateBox.x);
    expect(doneBox.y).toBeLessThan(restDateBox.y + restDateBox.height);
    expect(doneBox.y + doneBox.height).toBeGreaterThan(restDateBox.y);

    // More stays separate from the record button and keeps the date visible. It shows on row hover. More offers no
    // Done for now.
    await budget.hover();
    await expect(doneButton).toBeVisible();
    const more = budget.getByTestId('inbox-row-more');
    const dateBox = await date.boundingBox();
    await more.focus();
    await page.keyboard.press('Enter');
    const menu = page.locator('.inbox-row-menu');
    for (const name of ['View Contact', 'Mark as read', 'Mute conversation'])
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Done for now', exact: true })).toHaveCount(0);
    await expect(menu.getByTestId('inbox-row-star')).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'View Contact' })).toBeFocused();
    expect(await date.boundingBox()).toEqual(dateBox);
    await expect(doneButton).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more).toBeFocused();
    await expect(budget.getByTestId('inbox-row')).toHaveAttribute('data-unread', 'true');
    await expect(page).not.toHaveURL(/record=/);

    await (await openInboxMore(page, budget)).getByRole('menuitem', { name: 'View Contact' }).click();
    await expect(page).toHaveURL(/#\/contact\//);
    await page.getByRole('button', { name: /^Back to Inbox/ }).click();
    await expect(budget.getByTestId('inbox-row')).toHaveAttribute('data-unread', 'true');

    // 3. Done from the keyboard (inbox-attention "Done from the keyboard", "Done without a reply"): Enter on the row's
    // Done button marks the conversation done; the row leaves Needs your attention and joins no section, the waiting
    // count goes down by one, For your information keeps its count, focus moves to a stable list target, and the
    // notice says the conversation is done with Undo. Undo brings the row back, still unread. All three sections are
    // open, so "in no section" is checked in each.
    for (const bucket of ['caught-up', 'muted'] as const) {
      const toggle = page.getByTestId(`inbox-${bucket}-bucket`).getByRole('button').first();
      await expect(toggle.locator('.brief-inbox__bucket-count')).toBeVisible();
      await expect(headingPager(page, bucket)).toHaveCount(0);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    }
    // Nothing is in For your information yet: every other fixture sender is an Unknown contact on Never.
    await expect(page.getByText('No items for your information for this selection.')).toBeVisible();
    const [waiting, waitingMessages] = await summary(page, 'attention');
    const [caught, caughtMessages] = await summary(page, 'caught-up');
    const [muted, mutedMessages] = await summary(page, 'muted');
    expect([waiting, waitingMessages]).toEqual([2, 2]);
    expect([caught, caughtMessages]).toEqual([0, 0]);
    expect(muted).toBeGreaterThan(0);
    await expect(headingPager(page, 'muted').locator('.inbox-pager__range')).toHaveText(
      `1–${Math.min(25, muted)} conversations`,
    );
    await expect(headingPager(page, 'caught-up')).toHaveCount(0);
    await page.setViewportSize({ width: 900, height: 900 });
    for (const bucket of ['attention', 'muted'] as const) {
      const pager = headingPager(page, bucket);
      await expect(pager).toBeVisible();
      expect(await pager.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    const mutedToggle = header(page, 'muted').getByRole('button');
    const mutedPager = headingPager(page, 'muted');
    await mutedToggle.focus();
    await page.keyboard.press('Tab');
    await expect(mutedPager.getByRole('button', { name: 'Next page' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(mutedPager.locator('.inbox-pager__range')).toHaveText(`26–${Math.min(50, muted)} conversations`);
    await expect(mutedToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(header(page, 'caught-up').getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    await expect(headingPager(page, 'attention').locator('.inbox-pager__range')).toHaveText('1–2 conversations');
    await mutedPager.getByRole('button', { name: 'Previous page' }).click();
    await expect(mutedPager.locator('.inbox-pager__range')).toHaveText('1–25 conversations');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(row(page, 'muted', 'Budget review notes')).toHaveCount(0);
    await doneButton.focus();
    await page.keyboard.press('Enter');
    const toast = page.getByTestId('toast');
    await expect(toast).toContainText('Conversation marked done');
    await expect(toast.getByTestId('toast-action')).toHaveText('Undo');
    await expect(budget).toHaveCount(0);
    // A quick action does not open the conversation.
    await expect(page.getByTestId('inbox-page')).not.toHaveClass(/brief-inbox--reading/);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(1, 1, 'attention')}`,
    );
    await expect(header(page, 'caught-up')).toHaveAccessibleName(
      `For your information ${summaryText(caught, caughtMessages, 'caught-up')}`,
    );
    // In no section: not in Needs your attention (above), For your information or Muted by rule, and the counts of the
    // two lower sections do not move.
    await expect(row(page, 'caught-up', 'Budget review notes')).toHaveCount(0);
    await expect(row(page, 'muted', 'Budget review notes')).toHaveCount(0);
    await expect(header(page, 'muted')).toHaveAccessibleName(
      `Muted by rule ${summaryText(muted, mutedMessages, 'muted')}`,
    );
    // The row now in the removed row's place takes the focus.
    await expect(q3.getByTestId('inbox-row')).toBeFocused();
    await toast.getByTestId('toast-action').click();
    await expect(budget).toHaveCount(1);
    await expect(row(page, 'caught-up', 'Budget review notes')).toHaveCount(0);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(2, 2, 'attention')}`,
    );
    await expect(header(page, 'caught-up')).toHaveAccessibleName(
      `For your information ${summaryText(caught, caughtMessages, 'caught-up')}`,
    );
    await expect(budget.getByTestId('inbox-row')).toHaveClass(/inbox-row--unread/);
    await expect(budget.getByTestId('inbox-row-done')).toBeVisible();

    // Space on the focused Done button also marks the conversation done; its Undo brings the row back.
    await budget.getByTestId('inbox-row-done').focus();
    await page.keyboard.press('Space');
    await expect(budget).toHaveCount(0);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(1, 1, 'attention')}`,
    );
    const spaceToast = page.getByTestId('toast').last();
    await expect(spaceToast).toContainText('Conversation marked done');
    await spaceToast.getByTestId('toast-action').click();
    await expect(budget).toHaveCount(1);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(2, 2, 'attention')}`,
    );

    // A row that does not wait (inbox-attention "A row that does not wait"): a Muted by rule row shows no Done for
    // now, and its More offers none.
    const mutedRow = page.getByTestId('inbox-muted-list').locator('.brief-inbox__item').first();
    await expect(mutedRow).toBeVisible();
    await expect(mutedRow.getByTestId('inbox-row-done')).toHaveCount(0);
    const mutedMenu = await openInboxMore(page, mutedRow);
    await expect(mutedMenu.getByRole('menuitem', { name: 'Mute conversation', exact: true })).toBeVisible();
    await expect(mutedMenu.getByRole('menuitem', { name: 'Done for now', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('inbox-muted-bucket').getByRole('button').first().click();

    // A coarse pointer (touch emulation): the Done target is 44px, ends before the date, and stays inside its row,
    // top and bottom.
    const cdp = await page.context().newCDPSession(page);
    const setCoarse = async (enabled: boolean) => {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled, maxTouchPoints: enabled ? 5 : 1 });
      // A viewport change makes the window evaluate its media queries again.
      await page.setViewportSize({ width: 1439, height: 900 });
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(enabled);
    };
    await setCoarse(true);
    try {
      const coarseDone = (await budget.getByTestId('inbox-row-done').boundingBox())!;
      const coarseRow = (await budget.boundingBox())!;
      const coarseDate = (await date.boundingBox())!;
      expect([coarseDone.width, coarseDone.height]).toEqual([44, 44]);
      expect(coarseDone.y).toBeGreaterThanOrEqual(coarseRow.y);
      expect(coarseDone.y + coarseDone.height).toBeLessThanOrEqual(coarseRow.y + coarseRow.height);
      expect(coarseDone.x + coarseDone.width).toBeLessThanOrEqual(coarseDate.x);
      // The target still covers the date's line.
      expect(coarseDone.y).toBeLessThanOrEqual(coarseDate.y);
      expect(coarseDone.y + coarseDone.height).toBeGreaterThanOrEqual(coarseDate.y + coarseDate.height);
    } finally {
      await setCoarse(false);
      await cdp.detach();
    }

    // 4. Hover a mail sender (inbox-attention "Hover a mail sender"): the name is underlined, the card opens under the
    // row with the source header, then "Show messages from Anna Lopez…" and the setting with Always selected; the help
    // is closed, the row is not selected, it stays unread, and nothing loads or marks a record.
    await pointerAway(page);
    const recordReads = await countRecordReads(app);
    const readsBefore = await recordReads();
    const url = page.url();
    await trigger.hover();
    const card = page.getByTestId('inbox-sender-card');
    await expect(card).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger.locator('.inbox-row__sender-name--open')).toHaveCount(1);
    await expect(card.getByTestId('inbox-sender-card-head')).toHaveText(/^Gmail · \S/);
    await expect(card.getByTestId('inbox-sender-card-body')).toContainText('Show messages from Anna Lopez…');
    const choice = setting(card, 'Anna Lopez');
    await expect(choice.getByRole('button', { name: 'Always', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(card.getByTestId('inbox-sender-card-help-toggle')).toHaveAttribute('aria-expanded', 'false');
    // The card shows no reason, no provenance and no group label (D3, D4).
    for (const text of ['This person, on every source', 'wrote last', 'Your choice', 'From Favorites', 'is a Favorite'])
      await expect(card).not.toContainText(text);
    // The card hangs under the row.
    const rowBox = (await budget.getByTestId('inbox-row').boundingBox())!;
    expect((await card.boundingBox())!.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 1);
    await expect(budget.getByTestId('inbox-row')).toHaveAttribute('aria-pressed', 'false');
    expect(page.url()).toBe(url);
    await expect(budget.getByTestId('inbox-row')).toHaveClass(/inbox-row--unread/);
    // The quick actions stay shown while the card is open.
    await expect(budget.getByTestId('inbox-row-more')).toBeVisible();
    expect(await recordReads()).toEqual(readsBefore);
    // A hover card closes when the pointer leaves the trigger and the card.
    await pointerAway(page);
    await expect(card).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    // 5. Enter opens the card with the keyboard; What do these do? opens one line per choice, each with its mark, and
    // closes again; Escape closes the card and returns focus to the trigger.
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(card).toBeVisible();
    const help = card.getByTestId('inbox-sender-card-help-toggle');
    await expect(help).toHaveAccessibleName('What do these do?');
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await help.click();
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    const lines = card.getByTestId('inbox-sender-card-help').getByRole('listitem');
    await expect(lines).toHaveCount(3);
    await expect(lines.nth(0)).toContainText('Every message from Anna Lopez waits in Needs your attention');
    await expect(lines.nth(1)).toContainText('A message waits only when another rule is on Always');
    await expect(lines.nth(2)).toContainText('Messages from Anna Lopez go to Muted by rule.');
    for (let i = 0; i < 3; i++) await expect(lines.nth(i).getByRole('img', { name: /^Level: / })).toHaveCount(1);
    await help.click();
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    await expect(card.getByTestId('inbox-sender-card-help')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await recordReads()).toEqual(readsBefore);

    // 6. By priority (inbox-attention "A choice that keeps the row"): Direct messages still waits, so the row
    // stays and the card stays open with the new value and no notice; Reset follows Favorites again.
    await trigger.click();
    await expect(card).toBeVisible();
    await expect(choice.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
    await choice.getByRole('button', { name: 'By priority', exact: true }).click();
    await expect(choice.getByRole('button', { name: 'By priority', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), anna))
      .toMatchObject({ attention: { level: 'priorities', explicit: true } });
    await expect(budget).toHaveCount(1);
    await expect(card).toBeVisible();
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(2, 2, 'attention')}`,
    );
    await expect(page.getByTestId('toast')).toHaveCount(0);
    await card.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(choice.getByRole('button', { name: 'Always', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(card.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), anna))
      .toMatchObject({ attention: { level: 'always', explicit: false } });
    // A press on the trigger closes the card again.
    await trigger.click();
    await expect(card).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  } finally {
    await fixture.close();
  }
});

// Anna is a Favorite (the Always path) and no priority exists, so a later sent message still clears the conversation
// (inbox-attention "A reply clears the conversation"; only a priority-path row stays until Done).
test('a later held sent message moves the conversation to For your information; Never from the card mutes the sender', async () => {
  test.setTimeout(240_000);
  const fixture = await openFixture('brief-attention-turn-sent-e2e-');
  try {
    const { page, anna, sql } = fixture;
    await go(page, PRIORITIZED);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(2, 2, 'attention')}`,
    );
    await expect(row(page, 'attention', 'Q3 launch sync')).toHaveCount(1);
    const [caught, caughtMessages] = await summary(page, 'caught-up');
    expect(Number.isFinite(caught) && Number.isFinite(caughtMessages)).toBe(true);

    // The user's sent mail (the filing corpus's SENT message) is held in Anna's Q3 thread, one second after her mail:
    // a held sent message later than the incoming one. The Sent tab lists it (provider_sent=1).
    sql(`UPDATE gmail_messages SET
      thread_id=(SELECT thread_id FROM gmail_messages WHERE message_id='fx000001'),
      timestamp=(SELECT timestamp FROM gmail_messages WHERE message_id='fx000001')+1000
      WHERE message_id='fxfl0005'`);
    // A fresh read of the Inbox (the page re-mounts), as after a source check.
    await go(page, '/content');
    await expect(page.getByTestId('inbox-page')).toHaveCount(0);
    await go(page, PRIORITIZED);

    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(1, 1, 'attention')}`,
    );
    await expect(row(page, 'attention', 'Q3 launch sync')).toHaveCount(0);
    await expect(row(page, 'attention', 'Budget review notes')).toHaveCount(1);
    await expect(header(page, 'caught-up')).toHaveAccessibleName(
      `For your information ${summaryText(caught + 1, caughtMessages + 1, 'caught-up')}`,
    );
    await page.getByTestId('inbox-caught-up-bucket').getByRole('button').first().click();
    const replied = row(page, 'caught-up', /Q3 launch sync|Signed contract/);
    await expect(replied).toHaveCount(1);
    await expect(headingPager(page, 'caught-up').locator('.inbox-pager__range')).toHaveText(/^1–\d+ conversations$/);
    // The row names no reason for its section (D3).
    await expect(replied).not.toContainText('You replied');
    // A row in For your information does not wait: it shows no Done for now (inbox-attention "A row that does not
    // wait").
    await expect(replied.getByTestId('inbox-row-done')).toHaveCount(0);

    // Never from the card of the waiting row (inbox-attention "Never from the card"): every message of the sender moves
    // to Muted by rule, the card closes, and a notice names the change with Undo.
    await page.getByTestId('inbox-muted-bucket').getByRole('button').first().click();
    const [muted, mutedMessages] = await summary(page, 'muted');
    expect(Number.isFinite(muted) && Number.isFinite(mutedMessages)).toBe(true);
    await expect(row(page, 'muted', 'Budget review notes')).toHaveCount(0);
    const budget = row(page, 'attention', 'Budget review notes');
    const card = await openSenderCard(page, budget);
    await setting(card, 'Anna Lopez').getByRole('button', { name: 'Never', exact: true }).click();
    const toast = page.getByTestId('toast');
    await expect(toast).toContainText('Anna Lopez set to Never');
    await expect(toast.getByTestId('toast-action')).toHaveText('Undo');
    await expect(page.getByTestId('inbox-sender-card')).toHaveCount(0);
    // Focus does not stay on a removed node.
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement && document.activeElement !== document.body))
      .toBe(true);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(0, 0, 'attention')}`,
    );
    await expect(page.getByText('Nothing needs your attention for this selection.')).toBeVisible();
    await expect(header(page, 'caught-up')).toHaveAccessibleName(
      `For your information ${summaryText(caught, caughtMessages, 'caught-up')}`,
    );
    await expect(row(page, 'caught-up', /Q3 launch sync|Signed contract/)).toHaveCount(0);
    await expect(row(page, 'muted', 'Budget review notes')).toHaveCount(1);
    await expect(row(page, 'muted', /Q3 launch sync|Signed contract/)).toHaveCount(1);
    // Anna's two messages join Muted by rule. The Q3 thread was already there by the user's own Inbox copy (fx000002,
    // from the user's address, an Unknown sender on Never), so it adds messages, not a conversation.
    await expect(header(page, 'muted')).toHaveAccessibleName(
      `Muted by rule ${summaryText(muted + 1, mutedMessages + 2, 'muted')}`,
    );
    // The muted row's card reads the same choice, and so does the Contact.
    const mutedCard = await openSenderCard(page, row(page, 'muted', 'Budget review notes'));
    await expect(setting(mutedCard, 'Anna Lopez').getByRole('button', { name: 'Never', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await closeSenderCard(page);
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), anna))
      .toMatchObject({ attention: { level: 'never', explicit: true } });

    // Undo restores the inherited Favorite: the waiting row comes back.
    await toast.getByTestId('toast-action').click();
    await expect(row(page, 'attention', 'Budget review notes')).toHaveCount(1);
    await expect(header(page, 'attention')).toHaveAccessibleName(
      `Needs your attention ${summaryText(1, 1, 'attention')}`,
    );
    await expect
      .poll(() => page.evaluate((id) => window.brief.getContact(id), anna))
      .toMatchObject({ attention: { level: 'always', explicit: false } });
  } finally {
    await fixture.close();
  }
});

test('the sender card: a failed save keeps the value, and a shared sender shows no setting', async () => {
  test.setTimeout(240_000);
  const fixture = await openFixture('brief-attention-turn-card-e2e-');
  try {
    const { app, page, anna } = fixture;
    await go(page, PRIORITIZED);
    const budget = row(page, 'attention', 'Budget review notes');
    await expect(budget).toHaveCount(1);

    await test.step('Failed save keeps the value', async () => {
      // The save is refused in main: the setting keeps the committed value, the card shows the error, no row moves.
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('brief:setContactAttention');
        ipcMain.handle('brief:setContactAttention', () => {
          throw new Error('Owned test refusal');
        });
      });
      const card = await openSenderCard(page, budget);
      const choice = setting(card, 'Anna Lopez');
      await choice.getByRole('button', { name: 'Never', exact: true }).click();
      await expect(card.getByRole('alert')).toContainText('Could not save this rule');
      await expect(choice.getByRole('button', { name: 'Always', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(choice.getByRole('button', { name: 'Never', exact: true })).toHaveAttribute('aria-pressed', 'false');
      await expect(card).toBeVisible();
      await expect(budget).toHaveCount(1);
      await expect(page.getByTestId('toast')).toHaveCount(0);
      expect(await page.evaluate((id) => window.brief.getContact(id), anna)).toMatchObject({
        attention: { level: 'always', explicit: false },
      });
      await closeSenderCard(page);
    });

    await test.step('Shared sender shows no setting', async () => {
      // A second Contact holds Anna's address: the card shows the source header only and offers no setting.
      await page.evaluate(() =>
        window.brief.createContact({
          name: 'Anna Shared',
          identities: [{ kind: 'email', value: 'anna@example.com', placement: 'share' }],
        }),
      );
      await go(page, '/inbox?mode=standard&source=gmail');
      const shared = page.getByTestId('inbox-list').locator('.brief-inbox__item', { hasText: 'Budget review notes' });
      await expect(shared.getByTestId('inbox-row-shared')).toHaveCount(1, { timeout: 30_000 });
      const card = await openSenderCard(page, shared);
      await expect(card.getByTestId('inbox-sender-card-head')).toHaveText(/^Gmail/);
      await expect(card.getByTestId('inbox-sender-card-body')).toHaveCount(0);
      await expect(card.getByRole('group')).toHaveCount(0);
      await closeSenderCard(page);
    });
  } finally {
    await fixture.close();
  }
});

test('Writer on a channel row: the writer opens the card, the channel name does not', async ({}, info) => {
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const now = String(Date.now());
  const app = await launchSlackFixtureForTest({
    profileDir: owned.profileDir,
    fixtureEnv: {
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_NOW: now,
      BRIEF_NOTESTORE_PATH: join(owned.profileDir, 'absent'),
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
    },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    for (const channel of ['C1DESIGN', 'C2RANDOM', 'C3ENG']) await page.getByTestId(`slack-picker-${channel}`).check();
    await page.getByTestId('slack-picker-save').click();
    await settledInboxFixtures(page, ['slack']);
    // Every sender is an Unknown contact: handled as usual, every channel row is in a section.
    await page.evaluate(() => window.brief.setContactLevelDefaults({ unknown: 'usual' }));
    await go(page, '/inbox?mode=prioritized&source=slack');
    await expect(page.getByTestId('inbox-attention-bucket')).toBeVisible();
    for (const bucket of ['caught-up', 'muted'] as const) {
      const toggle = page.getByTestId(`inbox-${bucket}-bucket`).getByRole('button').first();
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
    }
    // A channel row reads "#channel | Writer": the writer, after the bar, is the trigger.
    const channelRows = page
      .locator('[data-testid$="-list"] .brief-inbox__item')
      .filter({ has: page.locator('.inbox-row__subject .inbox-row__sender-slot') });
    await expect(channelRows.first()).toBeVisible({ timeout: 30_000 });
    // The row whose writer is the sender that decides its section: its card offers the writer's setting.
    let chosen: { item: Locator; writer: string } | null = null;
    for (const item of await channelRows.all()) {
      const writer = (await item.locator('.inbox-row__subject .inbox-row__sender-slot').textContent())!.trim();
      await expect(item.getByTestId('inbox-row-sender')).toHaveText(writer);
      const card = await openSenderCard(page, item);
      // The body renders after the card's async Contact read: wait for it before the row counts as bodiless.
      const body = await card
        .getByTestId('inbox-sender-card-body')
        .waitFor({ timeout: 2_000 })
        .then(
          () => true,
          () => false,
        );
      await closeSenderCard(page);
      if (body) {
        chosen = { item, writer };
        break;
      }
    }
    expect(chosen, 'a channel row whose writer decides its section').not.toBeNull();
    const { item, writer } = chosen!;
    const channel = (await item.locator('.inbox-row__lead .inbox-row__name').textContent())!.trim();
    expect(channel).toMatch(/^#/);
    // The channel name opens no card: a pointer rest on it leaves every card closed.
    await item.locator('.inbox-row__lead .inbox-row__name').hover();
    await page.waitForTimeout(800);
    await expect(page.getByTestId('inbox-sender-card')).toHaveCount(0);
    // The header names Slack, the workspace and the channel; the setting is the writer's.
    const card = await openSenderCard(page, item);
    await expect(card.getByTestId('inbox-sender-card-head')).toHaveText(
      new RegExp(`^Slack · .+ · ${channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    );
    await expect(card.getByTestId('inbox-sender-card-body')).toContainText(`Show messages from ${writer}…`);
    await setting(card, writer).getByRole('button', { name: 'Never', exact: true }).click();
    // The writer's Contact holds the personal Never override.
    await expect
      .poll(() =>
        page.evaluate(async (name) => {
          const people = await window.brief.listContactsPage({ limit: 10, filter: 'all', query: name });
          const found = people.items.find((person) => person.displayName === name);
          return found ? (await window.brief.getContact(found.id))?.attention : null;
        }, writer),
      )
      .toMatchObject({ level: 'never', explicit: true });
    await closeSenderCard(page);
    // Standard has no attention facts: the row's own Contact pass names the writer's Contact, so the card is the same.
    await go(page, '/inbox?mode=standard&source=slack');
    const standardRow = page
      .getByTestId('inbox-list')
      .locator('.brief-inbox__item')
      .filter({ has: page.locator('.inbox-row__subject .inbox-row__sender-slot', { hasText: writer }) })
      .first();
    await expect(standardRow).toBeVisible({ timeout: 30_000 });
    const standardCard = await openSenderCard(page, standardRow);
    await expect(standardCard.getByTestId('inbox-sender-card-head')).toHaveText(/^Slack · .+ · #/);
    await expect(standardCard.getByTestId('inbox-sender-card-body')).toContainText(`Show messages from ${writer}…`);
    await expect(setting(standardCard, writer).getByRole('button', { name: 'Never', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await info.attach('channel-row-writer', { body: `${channel} | ${writer}`, contentType: 'text/plain' });
  } finally {
    await app.close();
    owned.cleanup();
  }
});

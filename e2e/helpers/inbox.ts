import { expect, type Locator, type Page } from '@playwright/test';
import type { InboxSource } from '../../src/shared/web/sourceInspection';

/** Fixture setup reads must take a committed snapshot, just as fresh UI reads do.
 * Only explicit generation fences retry; missing records and other errors fail.
 * Do not use this for cursor-refusal or failure-path assertions.
 */
export async function stableInboxRead<T>(read: () => Promise<T>): Promise<T> {
  let result!: T;
  await expect
    .poll(async () => {
      try {
        result = await read();
        return true;
      } catch (error) {
        if (/inbox-(?:conversations|scope)-changed/.test(String(error))) return false;
        throw error;
      }
    })
    .toBe(true);
  return result;
}

/** Before rewriting acquired fixture bytes/metadata, let their owners finish.
 * Sources remain connected so retention transitions still exercise real state.
 */
export async function settledInboxFixtures(page: Page, sources: readonly InboxSource[]): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async (selected) => {
          const [summaries, snapshots] = await Promise.all([
            window.brief.inspectionSummaries(),
            window.brief.listSourceSyncStatus(),
          ]);
          return selected.every((source) => {
            const accounts = summaries.filter((row) => row.source === source && row.accountId);
            return (
              accounts.length > 0 &&
              accounts.every((row) => row.phase === 'complete') &&
              accounts.every((account) => {
                const work = snapshots.find((row) => row.accountId === account.accountId);
                return work !== undefined && work.filePending === 0 && work.projectionPending === 0;
              })
            );
          });
        }, sources),
      { timeout: 60_000 },
    )
    .toBe(true);
}

/**
 * Whether an opened email target sits where inbox-conversations places it (improve-inbox-reply-composers D3): at the
 * top of the reader's scroller box, or as high as the history allows (the scroller is at its end), with its header
 * inside that box. Bounding boxes, not toBeVisible(): a row clipped by the scroller is still "visible".
 */
export async function emailTargetPlaced(target: Locator): Promise<boolean> {
  if (!(await target.count())) return false;
  return target.evaluate((node) => {
    const scroller = node.closest<HTMLElement>('.inbox-history-list'),
      header =
        node.querySelector<HTMLElement>('.inbox-email__header') ??
        node.querySelector<HTMLElement>('.content-inspector'),
      // The list item that holds the email: its top is the target's place in the reading area.
      item = node.closest<HTMLElement>('[data-item-index]') ?? (node as HTMLElement);
    if (!scroller || !header) return false;
    const hasRowHeader = !!node.querySelector('.inbox-email__header');
    const view = scroller.getBoundingClientRect(),
      offset = item.getBoundingClientRect().top - view.top,
      atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2;
    const headerInside = hasRowHeader
      ? header.getBoundingClientRect().bottom <= view.bottom + 1
      : header.getBoundingClientRect().top < view.bottom + 1;
    return offset >= -1 && headerInside && (offset <= 4 || atEnd);
  });
}

/**
 * A reader's email body (native-email-rendering): the Markdown body, or the original view of an HTML email, whose
 * text is inside its frame.
 */
export const readerBody = (scope: Page | Locator): Locator =>
  scope.locator('[data-testid="content-body"], [data-testid="email-original"]').first();

/** Wait until `text` shows in `scope`: in its own text or in the frame of an email it shows in the original view. */
export async function expectEmailText(scope: Locator, text: string, options: { timeout?: number } = {}): Promise<void> {
  await expect
    .poll(async () => {
      if ((await scope.innerText().catch(() => '')).includes(text)) return true;
      for (const frame of await scope.locator('iframe.email-original__frame').all()) {
        const body = await frame
          .contentFrame()
          .locator('body')
          .innerText()
          .catch(() => '');
        if (body.includes(text)) return true;
      }
      return false;
    }, options)
    .toBe(true);
}

/**
 * An Inbox view as the toolbar's View selector names it (compact-inbox-density-and-controls D2). Unread and Starred are
 * toggles of All in the Filters row (move-unread-starred-to-filters): use `openInboxFilter` or `setInboxFilter`.
 */
export type InboxViewLabel = 'All' | 'Threads' | 'Drafts & Sent';
/** All's Unread and Starred filters, toggles in the Filters row (move-unread-starred-to-filters). */
export type InboxFilterLabel = 'Unread' | 'Starred';
export const inboxFilterToggle = (page: Page, label: InboxFilterLabel): Locator =>
  page.getByTestId(label === 'Unread' ? 'inbox-filter-unread' : 'inbox-filter-starred');
/** Open the Filters row when it is closed. */
export async function openFiltersRow(page: Page): Promise<void> {
  if (!(await page.getByTestId('inbox-filters-row').count())) await page.getByTestId('inbox-filters-toggle').click();
  await expect(page.getByTestId('inbox-filters-row')).toBeVisible();
}
/** Turn All's Unread or Starred filter on or off from the Filters row. All must be open. */
export async function setInboxFilter(page: Page, label: InboxFilterLabel, on: boolean): Promise<void> {
  await openFiltersRow(page);
  const toggle = inboxFilterToggle(page, label);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(on));
}
/**
 * Open All with `label` the only one of Unread and Starred on: what choosing Unread or Starred in Inbox views did
 * before. From Threads, Drafts or Sent, All opens first.
 */
export async function openInboxFilter(page: Page, label: InboxFilterLabel): Promise<void> {
  await openFiltersRow(page);
  if (!(await inboxFilterToggle(page, label).count())) await chooseInboxView(page, 'All');
  await setInboxFilter(page, label === 'Unread' ? 'Starred' : 'Unread', false);
  await setInboxFilter(page, label, true);
}
/** The View selector's open menu. */
export const inboxViewMenu = (page: Page): Locator => page.locator('.inbox-menu--views');
/** One option of the open View selector menu. Its accessible name is its label, then its count when it shows one. */
export const inboxViewOption = (page: Page, label: InboxViewLabel): Locator =>
  inboxViewMenu(page).getByRole('menuitemradio', { name: new RegExp(`^${label}(,|$)`) });
/** Open the Sources popover and return its accessible surface. */
export async function openInboxSources(page: Page): Promise<Locator> {
  const panel = page.getByTestId('inbox-check-card');
  if (!(await panel.isVisible())) await page.getByTestId('inbox-sources').click();
  await expect(panel).toBeVisible();
  return panel;
}
export async function chooseInboxSource(page: Page, label: RegExp): Promise<void> {
  const panel = await openInboxSources(page);
  const option = panel.getByRole('button', { name: label });
  const nested = (await option.getAttribute('aria-haspopup')) === 'menu';
  await option.click();
  if (nested) await page.getByRole('menuitemradio', { name: /^All accounts/ }).click();
}
export async function openInboxViews(page: Page): Promise<void> {
  await openInboxSources(page);
  await page.getByTestId('inbox-view').click();
  await expect(inboxViewMenu(page)).toBeVisible();
}
export async function closeInboxViews(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(inboxViewMenu(page)).toHaveCount(0);
  await expect(page.getByTestId('inbox-view')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inbox-sources')).toBeFocused();
}
/** Choose a view from Sources. An Inbox view must be open. */
export async function chooseInboxView(page: Page, label: InboxViewLabel): Promise<void> {
  await openInboxViews(page);
  const option = inboxViewOption(page, label);
  if ((await option.getAttribute('aria-checked')) === 'true') {
    await closeInboxViews(page);
  } else {
    await option.click();
    await expect(page.getByTestId('inbox-check-card')).toHaveCount(0);
  }
}
export async function refreshInbox(page: Page): Promise<void> {
  await (await openInboxSources(page)).getByTestId('inbox-refresh').click();
}
/** XPath test for an element whose class list holds `brief-inbox__item`. */
const ROW_BOX = 'contains(concat(" ", normalize-space(@class), " "), " brief-inbox__item ")';
/**
 * The row's own box (`.brief-inbox__item`) for `row`: the record button, a control in the box, the box itself, or the
 * list item that holds the box. In grouped Needs your attention the list item also holds the priority group's band
 * above the box (add-inbox-priorities D11). The row's hover rules and controls belong to the box only, so the pointer
 * must go to the box, not to the list item.
 */
export const inboxRowBox = (row: Locator): Locator =>
  row.locator(`xpath=ancestor-or-self::*[${ROW_BOX}][1] | self::li/*[${ROW_BOX}]`);
export async function openInboxMore(page: Page, row: Locator): Promise<Locator> {
  // More shows on row hover, focus or an open menu only (unify-inbox-stars D7).
  const item = inboxRowBox(row);
  await item.hover();
  await item.getByTestId('inbox-row-more').click();
  const menu = page.locator('.inbox-row-menu');
  await expect(menu).toBeVisible();
  return menu;
}

/**
 * The number that a View selector option shows, or null when it shows none. The menu opens for the read and closes
 * again. An Inbox view must be open.
 */
export async function inboxViewCount(page: Page, label: InboxViewLabel): Promise<number | null> {
  await openInboxViews(page);
  const count = inboxViewOption(page, label).locator('.inbox-menu__count');
  await expect(inboxViewOption(page, label)).toBeVisible();
  const text = (await count.count()) ? await count.textContent() : null;
  await closeInboxViews(page);
  return text === null ? null : Number(text.replace(/,/g, ''));
}
/**
 * Open the People popup of the Inbox Filters row (on All or Unread), and open the Filters row first when it is closed.
 * Returns the popup.
 */
export async function openPeopleFilter(page: Page): Promise<Locator> {
  if (!(await page.getByTestId('inbox-filters-row').count())) await page.getByTestId('inbox-filters-toggle').click();
  await page.getByTestId('inbox-people').click();
  const popup = page.getByRole('dialog', { name: 'People' });
  await expect(popup.getByTestId('inbox-people-scroll')).toBeVisible();
  return popup;
}
/**
 * Open the sender card of an Inbox row (compact-inbox-density-and-controls D4) with a press on its sender trigger, and
 * return the card. `row` is the row's record button (`inbox-row`) or the list item that holds it.
 */
export async function openSenderCard(page: Page, row: Locator): Promise<Locator> {
  const item = inboxRowBox(row);
  await item.getByTestId('inbox-row-sender').click();
  const card = page.getByTestId('inbox-sender-card');
  await expect(card).toBeVisible();
  return card;
}
/** Close the open sender card with Escape. */
export async function closeSenderCard(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inbox-sender-card')).toHaveCount(0);
}
/** The source that an Inbox row names with its 14 px source mark ("Gmail", "Messages", ...). */
export const rowSource = (row: Locator): Promise<string | null> =>
  row.locator('.inbox-row__mark').first().getAttribute('aria-label');

/** Selected mail actions live in the shared header; other emails keep their own controls. */
export const emailActions = (page: Page, id: string): Locator =>
  page.locator(`[data-selected-email-actions="${id}"], [data-inbox-email="${id}"] .inbox-email__header`);
/** Disclose held context before addressing an individual message. No body is opened by this control. */
export async function revealEmailHistory(page: Page): Promise<void> {
  const show = page.getByRole('button', { name: /^Show \d+ (earlier|later|other) messages?$/ });
  if (await show.count()) await show.click();
}

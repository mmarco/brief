import {
  chooseInboxSource,
  chooseInboxView,
  closeSenderCard,
  emailActions,
  inboxFilterToggle,
  inboxViewCount,
  inboxViewMenu,
  inboxViewOption,
  openInboxFilter,
  openInboxSources,
  openInboxViews,
  openFiltersRow,
  setInboxFilter,
  closeInboxViews,
  openInboxMore,
  refreshInbox,
  openPeopleFilter,
  openSenderCard,
  rowSource,
  settledInboxFixtures,
  stableInboxRead,
  type InboxFilterLabel,
  type InboxViewLabel,
} from './helpers/inbox';
/**
 * The consolidated Inbox end to end (consolidate-inbox-filters 7.2; compact-inbox-density-and-controls 7.1) over the
 * Gmail, Apple Mail, iMessage, WhatsApp and Slack fixtures on an owned temporary profile: the View selector and its
 * counts, Email only and Messaging only across views and a relaunch, source and Brief stars, mixed Drafts & Sent, Threads, retired Chat links and Mark
 * all read in one Slack workspace.
 *
 * Gmail, Apple Mail, Slack and WhatsApp are the fixture pages of the browser path (add-browser-session-sources group
 * 17): Gmail holds the removed gog fixture's default six (or the filing corpus), Apple Mail signs in to the fixture
 * iCloud with Anna's flagged "Q3 launch sync", Slack holds the removed default corpus (#design starred in Slack) and
 * WhatsApp is the fixture WhatsApp Web. iMessage stays the local fixture. Test-only seeds, written into this spec's own
 * profile as e2e/inbox-membership.spec.ts does: Gmail STARRED, DRAFT and SENT labels on three fixture messages.
 * In WhatsApp the user starred Ana's older question (ANA1), set on the fixture WhatsApp Web before its pairing.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { conversationHref, type ChatReadJob } from '../src/shared/web/chat';
import type { InboxFilterAccountCount } from '../src/shared/web/inboxConversations';

import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { seedRetainedAppleFixtures, appendRetainedMessageFixture } from './helpers/retainedAppleFixtures';
import { annaQ3IcloudMail, connectAppleMailFixture, connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  defaultSixGmailMessages,
  filingGmailMessages,
  gmailImportComplete,
} from './helpers/gmailFixtureMail';
import { SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import {
  chooseDefaultSlackCorpus,
  defaultSlackCorpus,
  SLACK_DEFAULT_CHOSEN,
} from './helpers/slackFixtureDefaultCorpus';
import { connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';
import { ANA, ANA_PAGE, whatsappFixture } from './helpers/whatsappSending';

const anchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
const olderFixtureStart = Number(anchor) - 2 * 86_400_000;
const fixtureEnv = (profile: string, originals: string) => ({
  ...process.env,
  BRIEF_GMAIL_FIXTURE: '1',
  BRIEF_APPLE_MAIL_FIXTURE: '1',
  BRIEF_IMESSAGE_FIXTURE: '1',
  BRIEF_WHATSAPP_FIXTURE: '1',
  BRIEF_SLACK_FIXTURE: '1',
  IMSG_STUB_NOW: anchor,
  IMSG_STUB_ATTACHMENTS_ROOT: originals,
});
/**
 * Connects `sources`: Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six, iMessage
 * connects its local fixture.
 */
async function connectSources(
  app: ElectronApplication,
  page: Page,
  profile: string,
  sources: readonly ('gmail' | 'imessage')[],
): Promise<void> {
  if (sources.includes('gmail')) await connectGmailDefaultSix(app, page, profile);
  if (sources.includes('imessage'))
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
}
/**
 * Signs in to the fixture Slack workspace Acme with the removed default corpus, chooses the conversations the removed
 * picker held after the user checked #random and #eng, and waits for the first walk.
 */
async function connectSlackDefault(app: ElectronApplication, page: Page, profile: string): Promise<void> {
  await connectSlackFixtureWith(app, page, profile, () =>
    addSlackCorpus(app, SLACK_ACME.team, defaultSlackCorpus(Number(anchor))),
  );
  await chooseDefaultSlackCorpus(page, slackAccountId(profile, SLACK_ACME), SLACK_DEFAULT_CHOSEN);
  await slackFirstImportDone(profile);
}
/** The source mark of a mail row. */
const MAIL_ROW = /^(Gmail|Apple Mail)$/;
/** The sidebar holds Inbox only: no view list and no disclosure (compact-inbox-density-and-controls D2). */
const sidebarViews = (page: Page) => page.locator('aside.sidebar').getByRole('list', { name: 'Inbox filters' });
const inboxLink = (page: Page) => page.locator('a.sidebar__inbox-link');
const choose = chooseInboxSource;
type CountKey = Exclude<keyof InboxFilterAccountCount, 'accountId' | 'source'>;
/** A count summed over every account, or over the accounts of `sources`. */
const sum = (rows: readonly InboxFilterAccountCount[], key: CountKey, sources?: readonly string[]) =>
  rows.filter((row) => !sources || sources.includes(row.source)).reduce((n, row) => n + row[key], 0);
const EMAIL = ['gmail', 'apple-mail'] as const;
/** The Mark all read reports this window received after the spec started listening. */
type JobReports = { __markAllReports: ChatReadJob[] };
const outboxRows = (page: Page) => page.getByTestId('inbox-outbox-list').getByTestId('inbox-row');
const counts = (page: Page) => stableInboxRead(() => page.evaluate(() => window.brief.inboxFilterCounts()));
/**
 * The View selector option's count settles on the sum main gives for `key` (over `sources` when given), which must be
 * above 0. Both are re-read on each try: a check may commit while the count settles. The menu opens for the check and
 * closes again.
 */
async function expectBadge(page: Page, name: InboxViewLabel, key: CountKey, sources?: readonly string[]) {
  await openInboxViews(page);
  const badge = inboxViewOption(page, name).locator('.inbox-menu__count');
  await expect
    .poll(async () => {
      const n = sum(await counts(page), key, sources);
      return n > 0 && JSON.stringify(await badge.allTextContents()) === JSON.stringify([n.toLocaleString()]);
    })
    .toBe(true);
  await closeInboxViews(page);
}
/**
 * A Filters row toggle shows its name only, with no count (refine-dock-citations-and-inbox-controls D4), also while
 * main holds a count above 0 for `key` (over `sources` when given).
 */
async function expectToggleWithoutCount(
  page: Page,
  name: InboxFilterLabel,
  key: CountKey,
  sources?: readonly string[],
) {
  await openFiltersRow(page);
  const toggle = inboxFilterToggle(page, name);
  await expect.poll(async () => sum(await counts(page), key, sources)).toBeGreaterThan(0);
  await expect(toggle).toHaveAccessibleName(name);
  await expect(toggle).toHaveText(name);
  await expect(toggle.locator('.brief-inbox__filter-count')).toHaveCount(0);
}

test('Inbox filters: View selector, counts, Email/Messaging only across views and relaunch, stars, drafts and sent, threads, old links, Mark all read', async ({}, info) => {
  test.setTimeout(300_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, {
      imessage: true,
      contacts: true,
      now: Number(anchor),
      attachmentsRoot: originals,
    });
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: fixtureEnv(profile, originals) });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  try {
    let page = await launch();
    // Connect the five sources (add-browser-session-sources group 17): Gmail, Apple Mail, WhatsApp and Slack sign in
    // to their fixture pages, iMessage connects its local fixture. WhatsApp comes before Slack: after a large Slack
    // selection its pairing window did not open within 60 s.
    const fixtureApp = app!;
    await connectGmailDefaultSix(fixtureApp, page, profile);
    if (process.platform !== 'win32')
      expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    // Anna's "Q3 launch sync", flagged in iCloud Mail: Apple Mail's own flag.
    await connectAppleMailFixture(fixtureApp, page, profile, [annaQ3IcloudMail(Number(anchor), { flagged: true })]);
    // In WhatsApp the user starred Ana's older question: WhatsApp's own star.
    await connectWhatsappFixtureWith(fixtureApp, page, profile, [], () =>
      whatsappFixture(fixtureApp).star(ANA_PAGE, 'ANA1', true),
    );
    await connectSlackDefault(fixtureApp, page, profile);
    await go(page, '/');
    // The fixture Apple Account never reaches the settled state this wait reads; its connect waited for its messages.
    await settledInboxFixtures(
      page,
      process.platform === 'win32' ? ['gmail', 'whatsapp', 'slack'] : ['gmail', 'imessage', 'whatsapp', 'slack'],
    );
    // WhatsApp's stars arrive with its check: the fixture WhatsApp Web stars one held message.
    await expect.poll(() => n('SELECT count(*) n FROM whatsapp_starred_state'), { timeout: 60_000 }).toBe(1);
    expect(n('SELECT count(*) n FROM whatsapp_starred_messages')).toBe(1);
    expect(n('SELECT count(*) n FROM slack_conversations WHERE starred=1')).toBeGreaterThan(0);
    expect(
      n("SELECT count(*) n FROM apple_mail_messages WHERE rfc_message_id='<fixture-anna-1@example.com>' AND flagged=1"),
    ).toBe(1);

    // Test-only seeds: a starred, a draft and a sent Gmail message.
    const gmail = all<{ id: string }>('SELECT record_id id FROM gmail_messages ORDER BY timestamp DESC, record_id');
    expect(gmail.length).toBeGreaterThanOrEqual(3);
    const [starredMail, draftMail, sentMail] = gmail as [(typeof gmail)[0], (typeof gmail)[0], (typeof gmail)[0]];
    {
      const db = new Database(join(profile, 'brief.db'));
      db.transaction(() => {
        db.prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'STARRED')").run(
          starredMail.id,
        );
        // A Gmail draft is never in the Inbox.
        db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='INBOX'").run(draftMail.id);
        db.prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'DRAFT')").run(draftMail.id);
        db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='INBOX'").run(sentMail.id);
        db.prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'SENT')").run(sentMail.id);
      })();
      db.close();
    }
    // The seeds were written outside the app, so no change event announces them. Window focus is one of the count
    // store's re-read triggers (otherwise its next re-read is the 30 s fallback); every badge check below also polls
    // against a fresh inboxFilterCounts read, so this only shortens the wait.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    // 1. The View selector and its counts. Choosing Inbox opens All; the sidebar shows no view links.
    await inboxLink(page).click();
    await expect(page).toHaveURL(/#\/inbox$/);
    const prioritizedMode = () => page.getByRole('tab', { name: 'Prioritized', exact: true });
    const standardMode = () => page.getByRole('tab', { name: 'Standard', exact: true });
    await expect(prioritizedMode()).toHaveAttribute('aria-selected', 'true');
    await expect(
      page.getByText('A message waits in Needs your attention until you reply or mark it done.'),
    ).toHaveCount(0);
    await standardMode().click();
    await expect(page).toHaveURL(/mode=standard/);
    await page.locator('.brief-inbox__list:visible').getByTestId('inbox-row').first().click();
    await expect(page).toHaveURL(/record=/);
    const selectedAddress = page.url();
    await page.getByRole('button', { name: /^Back to / }).click();
    await expect(standardMode()).toHaveAttribute('aria-selected', 'true');
    await expect(page).not.toHaveURL(/record=/);
    await page.getByRole('button', { name: /^Forward to / }).click();
    await expect(page).toHaveURL(selectedAddress);
    await page.reload();
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await expect(standardMode()).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(selectedAddress);
    await inboxLink(page).click();
    await expect(prioritizedMode()).toHaveAttribute('aria-selected', 'true');
    await expect(sidebarViews(page)).toHaveCount(0);
    await expect(page.locator('aside.sidebar .sidebar__disclosure')).toHaveCount(0);
    await expect(inboxLink(page)).toHaveAttribute('aria-current', 'page');
    await openInboxViews(page);
    await expect(page.getByTestId('inbox-view')).toHaveAccessibleName('Inbox views: All');
    // Unread and Starred are filters in the Filters row, not views (move-unread-starred-to-filters).
    await expect(inboxViewMenu(page).getByRole('menuitemradio')).toHaveText([/^All/, /^Threads/, /^Drafts & Sent/]);
    await expect(inboxViewOption(page, 'All')).toHaveAttribute('aria-checked', 'true');
    await closeInboxViews(page);
    await openFiltersRow(page);
    expect(
      await page
        .getByTestId('inbox-filters-row')
        .getByRole('button')
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-testid'))),
    ).toEqual(['inbox-filter-unread', 'inbox-filter-starred', 'inbox-people', 'inbox-attachments', 'inbox-date-range']);
    const first = await counts(page);
    expect(new Set(first.map((row) => row.source))).toEqual(
      new Set(['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack']),
    );
    expect(sum(first, 'starred')).toBeGreaterThanOrEqual(4);
    expect(sum(first, 'drafts')).toBeGreaterThanOrEqual(1);
    // Under All sources Unread and Threads show the counts main gives; Threads has a discussion with a new reply
    // (Slack's followed thread), so its absence under Email only below is a real suppression.
    expect(sum(first, 'threadsWithNewReplies')).toBeGreaterThan(0);
    await expectToggleWithoutCount(page, 'Unread', 'unread');
    await expectToggleWithoutCount(page, 'Starred', 'starred');
    await expectBadge(page, 'Threads', 'threadsWithNewReplies');
    // Inbox in the sidebar carries the unread count in every Inbox view.
    const inboxBadge = page.getByTestId('sidebar-inbox-unread').locator('[aria-hidden="true"]');
    await expect
      .poll(async () => (await inboxBadge.textContent()) === sum(await counts(page), 'unread').toLocaleString())
      .toBe(true);

    // 2. Email only holds across Unread, Starred and Drafts & Sent; each list shows only mail rows.
    await setInboxFilter(page, 'Unread', true);
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(inboxLink(page)).toHaveAttribute('aria-current', 'page');
    // The list title stays Inbox with a filter on.
    await expect(page.getByTestId('inbox-list-title-line').getByRole('heading')).toHaveText('Inbox');
    await choose(page, /^Email only/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?only=email&mode=prioritized$/);
    // The toggles stay without a count under a narrowed source choice.
    await expectToggleWithoutCount(page, 'Unread', 'unread', EMAIL);
    await expectToggleWithoutCount(page, 'Starred', 'starred', EMAIL);
    const emailOnly = await counts(page);
    expect(sum(emailOnly, 'unread', EMAIL)).toBeLessThan(sum(emailOnly, 'unread'));
    for (const [view, path, list] of [
      ['Unread', 'unread', 'inbox-list'],
      ['Starred', 'starred', 'inbox-starred-list'],
      ['Drafts & Sent', 'drafts', 'inbox-outbox-list'],
    ] as const) {
      // Unread is on already. Starred keeps the mode of All in its address (move-unread-starred-to-filters).
      if (view === 'Starred') {
        await openInboxFilter(page, 'Starred');
        await expect(page).toHaveURL(new RegExp(`#/inbox/${path}\\?only=email&mode=standard$`));
      } else if (view !== 'Unread') {
        await chooseInboxView(page, view);
        await expect(page).toHaveURL(new RegExp(`#/inbox/${path}\\?only=email$`));
      } else await standardMode().click();
      const rows = page.getByTestId(list).getByTestId('inbox-row');
      await expect(rows.first()).toBeVisible();
      for (const row of await rows.all()) expect(await rowSource(row)).toMatch(MAIL_ROW);
    }
    // Spec scenario "Mixed drafts": the Gmail DRAFT message is a Drafts row whose sender card names its account and
    // Draft in Gmail.
    // The Gmail draft's row on the open window (a relaunch below replaces the window).
    const gmailDraft = () => page.getByTestId('inbox-outbox-list').locator(`[data-inbox-record$="${draftMail.id}"]`);
    await expect(gmailDraft()).toHaveCount(1);
    await expect(gmailDraft()).not.toContainText('Draft in Gmail');
    await expect((await openSenderCard(page, gmailDraft())).getByTestId('inbox-sender-card-head')).toHaveText(
      /^Gmail · .+ · Draft in Gmail$/,
    );
    await closeSenderCard(page);
    // Threads under Email only reads nothing: no count, the mail empty state and a way to Messaging only.
    expect(await inboxViewCount(page, 'Threads')).toBeNull();
    await chooseInboxView(page, 'Threads');
    await expect(page.getByText('Mail threads stay together in their conversation in Inbox.')).toBeVisible();
    await expect(page.getByTestId('inbox-threads')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show Messaging only' }).click();
    await expect(page).toHaveURL(/#\/inbox\/threads\?only=messaging$/);
    await expect(page.getByTestId('inbox-threads')).toBeVisible();
    await expect(page.locator('.chat-list-card').first()).toBeVisible();

    // 3. A relaunch keeps Messaging only and a closed Filters row (harmonize-inbox-view-controls "Closed row keeps the
    // scope visible"); Inbox keeps its unread count throughout.
    await expect(page.getByTestId('inbox-sources')).toContainText('Messaging only');
    await page.getByTestId('inbox-filters-toggle').click();
    await expect(page.getByTestId('inbox-filters-row')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const saved = await window.brief.inboxNavigation();
          return JSON.stringify([saved.choice, saved.filtersRowShown]);
        }),
      )
      .toBe(JSON.stringify([{ kind: 'group', group: 'messaging' }, false]));
    await app!.close();
    page = await launch();
    // Each launch starts with the icon rail; Favorites below are in the wide sidebar (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await expect(sidebarViews(page)).toHaveCount(0);
    await expect(page.getByTestId('sidebar-inbox-unread')).toBeVisible();
    await inboxLink(page).click();
    await expect(page).toHaveURL(/#\/inbox\?only=messaging$/);
    await expect(sidebarViews(page)).toHaveCount(0);
    await expect(page.getByTestId('sidebar-inbox-unread')).toBeVisible();
    await expect(page.getByTestId('inbox-filters-row')).toHaveCount(0);
    await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 1 active');
    await expect(page.getByTestId('inbox-sources')).toContainText('Messaging only');
    await page.getByTestId('inbox-filters-toggle').click();
    await expect(page.getByTestId('inbox-filters-row')).toBeVisible();

    // 4. Starred under All sources holds every source's own star, then a Brief star on a Messages chat, which is
    // that chat's Chat favorite. Clear filters returns to All sources (harmonize-inbox-view-controls "Clear filters").
    await page.getByTestId('inbox-filters-row').getByRole('button', { name: 'Clear filters' }).click();
    await expect(page).toHaveURL(/#\/inbox\?mode=prioritized$/);
    await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters');
    await expect(page.getByTestId('inbox-sources')).toContainText('All sources');
    await setInboxFilter(page, 'Starred', true);
    await expect(page).toHaveURL(/#\/inbox\/starred\?mode=prioritized$/);
    await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 1 active');
    // Prioritized / Standard and Sort leave while Starred is on; People and Attachments stay, unavailable.
    await expect(prioritizedMode()).toHaveCount(0);
    await expect(page.getByTestId('inbox-sort')).toHaveCount(0);
    for (const id of ['inbox-people', 'inbox-attachments'])
      await expect(page.getByTestId(id)).toHaveAttribute('aria-description', 'Not available with Starred');
    const starredList = page.getByTestId('inbox-starred-list');
    // Each source's own star sets the row's one star control (unify-inbox-stars D6): a pressed "Remove star", with no
    // read-only mark beside it. The row's text does not name the origin (D1); the sender card's header does.
    for (const [mark, origin] of [
      ['Gmail', 'Starred in Gmail'],
      ['Apple Mail', 'Flagged in Apple Mail'],
      ['Slack', 'Starred channel in Slack'],
      ['WhatsApp', 'Starred in WhatsApp'],
    ] as const) {
      const row = starredList
        .getByTestId('inbox-row')
        .filter({ has: page.locator(`.inbox-row__mark[aria-label="${mark}"]`) })
        .first();
      await expect(row).toBeVisible({ timeout: 30_000 });
      const control = row.locator('..').getByTestId('inbox-row-star');
      await expect(control).toHaveAttribute('aria-pressed', 'true');
      await expect(control).toHaveAccessibleName('Remove star');
      await expect((await openSenderCard(page, row)).getByTestId('inbox-sender-card-head')).toContainText(origin);
      await closeSenderCard(page);
    }
    await expect(starredList.getByRole('img', { name: /^(Starred|Flagged) in / })).toHaveCount(0);
    await expect(starredList.getByTestId('inbox-row').filter({ hasText: /Starred in|Flagged in/ })).toHaveCount(0);
    // The sender card's header names where the star is set (inbox-attention "Content").
    const gmailStarred = starredList
      .getByTestId('inbox-row')
      .filter({ has: page.locator('.inbox-row__mark[aria-label="Gmail"]') })
      .first();
    await expect((await openSenderCard(page, gmailStarred)).getByTestId('inbox-sender-card-head')).toContainText(
      'Starred in Gmail',
    );
    await closeSenderCard(page);
    // A source star is the row's one set star control (unify-inbox-stars D6).
    await expect(gmailStarred.locator('..').getByTestId('inbox-row-star')).toHaveAttribute('aria-pressed', 'true');
    expect(n("SELECT count(*) n FROM chat_favorites WHERE kind='conversation'")).toBe(0);
    // Unread and Starred together list the starred conversations with an unread message, the narrowed read's rows
    // (move-unread-starred-to-filters D2); Mark all read is not offered. The starred Gmail message is unread in Brief.
    await page.evaluate((id) => window.brief.setRecordRead(id, false), starredMail.id);
    await setInboxFilter(page, 'Unread', true);
    await expect(page).toHaveURL(/#\/inbox\/starred\?mode=prioritized&unread=1$/);
    await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 2 active');
    const narrowed = await page.evaluate(() => window.brief.inboxStarred({ choice: { kind: 'all' }, unread: true }));
    expect(narrowed.rows.some((row) => row.conversation.source === 'gmail')).toBe(true);
    await expect(starredList.getByTestId('inbox-row')).toHaveCount(narrowed.rows.length);
    await expect(page.getByTestId('inbox-mark-all-read')).toHaveCount(0);
    // Starred off while Unread is on opens Unread, not All.
    await setInboxFilter(page, 'Starred', false);
    await expect(page).toHaveURL(/#\/inbox\/unread\?mode=prioritized$/);
    await expect(inboxFilterToggle(page, 'Unread')).toHaveAttribute('aria-pressed', 'true');
    // An old Starred address opens All with the Starred toggle pressed.
    await go(page, '/inbox/starred');
    await expect(inboxFilterToggle(page, 'Starred')).toHaveAttribute('aria-pressed', 'true');
    await expect(inboxFilterToggle(page, 'Unread')).toHaveAttribute('aria-pressed', 'false');
    await openInboxSources(page);
    await expect(page.getByTestId('inbox-view')).toHaveAccessibleName('Inbox views: All');
    await page.keyboard.press('Escape');
    await openInboxFilter(page, 'Unread');
    await standardMode().click();
    const messagesRow = page
      .getByTestId('inbox-list')
      .locator('.brief-inbox__item')
      .filter({ has: page.locator('.inbox-row__mark[aria-label="Messages"]') })
      .first();
    await expect(messagesRow).toBeVisible();
    await messagesRow.hover();
    const star = messagesRow.getByTestId('inbox-row-star');
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(() => n("SELECT count(*) n FROM chat_favorites WHERE kind='conversation' AND source='imessage'"))
      .toBe(1);
    // The Chat switch changes the lower rail only; its Favorites hold the starred chat.

    await expect(page).toHaveURL(/#\/inbox\/unread\?mode=standard$/);
    // Beside Slack's own favorite (the starred #design), the starred Messages chat.
    const favorite = all<{ id: string }>(
      "SELECT conversation_id id FROM chat_favorites WHERE kind='conversation' AND source='imessage'",
    )[0]!.id;
    const favorites = page.getByTestId('chat-favorite-list').locator('a.chat-rail-row');
    await expect(favorites.filter({ hasText: 'design' })).toHaveCount(1);
    await expect(
      favorites.and(page.locator(`[href*=${JSON.stringify(`/${encodeURIComponent(favorite)}?source=imessage`)}]`)),
    ).toHaveCount(1);
    await expect(favorites).toHaveCount(2);
    await openInboxFilter(page, 'Starred');
    const briefStarred = starredList
      .getByTestId('inbox-row')
      .filter({ has: page.locator('.inbox-row__mark[aria-label="Messages"]') });
    await expect(briefStarred).toHaveCount(1);
    await expect((await openSenderCard(page, briefStarred)).getByTestId('inbox-sender-card-head')).toContainText(
      'Starred in Brief',
    );
    await closeSenderCard(page);

    // 5. Drafts & Sent mixes a Brief local draft (made through New chat) with the Gmail draft, then lists sent mail
    // and messages; opening an outbox row marks nothing read.
    const slackAccount = first.find((row) => row.source === 'slack')!.accountId;
    await go(page, '/chat/new');
    await page.getByLabel('Source account').selectOption(slackAccount);
    await page.getByRole('combobox', { name: 'Add recipients' }).fill('Anna');
    await page.locator('.chat-recipient-results [role="option"]').first().click();
    await page.getByRole('button', { name: 'Start local draft', exact: true }).click();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Prepared inbox filters note');
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await inboxLink(page).click();
    await chooseInboxView(page, 'Drafts & Sent');
    await expect(page).toHaveURL(/#\/inbox\/drafts$/);
    const localRow = outboxRows(page).filter({ hasText: 'Prepared inbox filters note' });
    await expect(localRow).toHaveCount(1);
    await expect((await openSenderCard(page, localRow)).getByTestId('inbox-sender-card-head')).toHaveText(
      /^Slack · .+ · Saved in Brief$/,
    );
    await closeSenderCard(page);
    await expect(gmailDraft()).toHaveCount(1);
    const readBefore = n('SELECT count(*) n FROM record_read_state');
    await localRow.click();
    await expect(
      page.getByTestId('inbox-local-draft').getByRole('textbox', { name: 'Message', exact: true }),
    ).toHaveValue('Prepared inbox filters note');
    await gmailDraft().click();
    // A Gmail draft is edited in Brief (add-gmail-compose): Edit draft beside the reader's Open in Gmail, and no
    // read-only note (Apple Mail and Outlook drafts keep theirs; outlook-mail.spec.ts).
    await expect(page.getByTestId('inbox-edit-draft')).toHaveText('Edit draft');
    await expect(page.getByRole('button', { name: /^Open in Gmail/ }).first()).toBeVisible();
    await expect(page.getByTestId('inbox-mail-draft-note')).toHaveCount(0);
    await page.getByTestId('outbox-tab-sent').click();
    await expect(page).toHaveURL(/#\/inbox\/sent$/);
    await expect(outboxRows(page).first()).toBeVisible();
    const sentSources = await outboxRows(page)
      .locator('.inbox-row__mark')
      .evaluateAll((marks) => marks.map((mark) => mark.getAttribute('aria-label')));
    expect(sentSources).toContain('Gmail');
    expect(sentSources.some((source) => source !== 'Gmail' && source !== 'Apple Mail')).toBe(true);
    // A sent chat message opens in the chat reader, which marks displayed messages read anywhere else, while its
    // account holds unread messages it could have marked.
    const CHAT_LABELS = { slack: 'Slack', whatsapp: 'WhatsApp', imessage: 'Messages' } as const;
    const sentBefore = await counts(page);
    const chat = sentBefore.find(
      (row) =>
        row.source in CHAT_LABELS &&
        row.unread > 0 &&
        sentSources.includes(CHAT_LABELS[row.source as keyof typeof CHAT_LABELS]),
    )!;
    expect(chat).toBeTruthy();
    const label = CHAT_LABELS[chat.source as keyof typeof CHAT_LABELS];
    await outboxRows(page)
      .filter({ has: page.locator(`.inbox-row__mark[aria-label="${label}"]`) })
      .first()
      .click();
    await expect(page.getByTestId('inbox-chat-history').or(page.getByTestId('inbox-thread-history'))).toBeVisible();
    // A floor only: a displayed reader would have marked by now. Nothing may be marked, in the account or anywhere.
    await page.waitForTimeout(500);
    expect((await counts(page)).find((row) => row.accountId === chat.accountId)!.unread).toBe(chat.unread);
    expect(n('SELECT count(*) n FROM record_read_state')).toBe(readBefore);

    // 6. Retired Chat links open their Inbox view with the source they name and select the Chat rail; an old
    // Inbox unread link opens Unread.
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Knowledge', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('aside.sidebar .chat-rail-body')).toBeVisible();
    await go(page, '/chat/threads?source=slack');
    await expect(page).toHaveURL(/#\/inbox\/threads\?source=slack$/);
    await expect(page.locator('aside.sidebar .chat-rail-body')).toBeVisible();
    await go(page, '/chat/unread?source=imessage');
    await expect(page).toHaveURL(/#\/inbox\/unread\?source=imessage$/);
    await go(page, '/inbox?source=gmail&unread=1');
    await expect(page).toHaveURL(/#\/inbox\/unread\?source=gmail$/);

    // 7. Mark all read in the Slack workspace marks exactly its unread messages in Brief: other accounts keep their
    // unread state and no Slack read point moves.
    const before = await counts(page);
    const slackUnread = before.find((row) => row.accountId === slackAccount)!.unread;
    expect(slackUnread).toBeGreaterThan(0);
    const providerRead = all('SELECT conversation_id,last_read FROM slack_conversations ORDER BY conversation_id');
    await go(page, `/inbox/unread?source=slack&account=${encodeURIComponent(slackAccount)}&mode=standard`);
    await expect(page.getByTestId('inbox-list').getByTestId('inbox-row').first()).toBeVisible();
    // Record this window's job reports from here on: the job is the one the click below starts.
    await page.evaluate(() => {
      const reports: ChatReadJob[] = [];
      (window as unknown as JobReports).__markAllReports = reports;
      window.brief.onInboxLocalChanged((change) => {
        if (change.kind === 'inbox-mark-all-read' && change.readJob) reports.push(change.readJob);
      });
    });
    await page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read', exact: true }).click();
    await expect(page.getByTestId('inbox-mark-all-read').getByRole('status')).toHaveText(
      /^Marked [\d,]+ read in Brief\.$/,
      {
        timeout: 60_000,
      },
    );
    const reports = await page.evaluate(() => (window as unknown as JobReports).__markAllReports);
    expect(new Set(reports.map((report) => report.id)).size).toBe(1);
    const done = reports.at(-1)!;
    expect(done.state).toBe('complete');
    expect(done.total).toBe(slackUnread);
    expect(done.processed - done.skipped).toBe(slackUnread);
    const after = await counts(page);
    expect(after.find((row) => row.accountId === slackAccount)!.unread).toBe(0);
    for (const row of after.filter((r) => r.accountId !== slackAccount))
      expect(row.unread).toBe(before.find((b) => b.accountId === row.accountId)!.unread);
    expect(all('SELECT conversation_id,last_read FROM slack_conversations ORDER BY conversation_id')).toEqual(
      providerRead,
    );
  } catch (error) {
    // Diagnostics only: a failure here never replaces the test's own error.
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed()) {
        await info.attach('inbox-filters-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
        await page.screenshot({ animations: 'disabled', path: info.outputPath('inbox-filters-failure.png') });
      }
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('inbox-filters-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=Remove star on a conversation that Slack starred (unify-inbox-stars inbox-filters "Remove a Slack
// star from the row", chat-favorites "Slack star plus local star"); fails_when=the Slack-starred channel's row star is not
// set, Remove star leaves it in Starred or Chat Favorites, claims a Slack change, or a later Slack check brings it back;
// why_new=unify-inbox-stars 5.1
test('Remove star on a Slack-starred channel takes it out of Starred and Favorites, after a Slack check too', async ({}, info) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    logs: string[] = [];
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, BRIEF_SLACK_FIXTURE: '1' },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1600, height: 960 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    return page;
  };
  const n = (sql: string): number => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return (db.prepare(sql).get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  const lastSlackSuccess = (page: Page) =>
    page.evaluate(
      async () => (await window.brief.listSourceSyncStatus()).find((row) => row.source === 'slack')?.lastSuccessAt ?? 0,
    );
  /** Starred with only Starred on, and Chat Favorites, as the user sees them. */
  const starredDesign = (page: Page) =>
    page
      .getByTestId('inbox-starred-list')
      .locator('.brief-inbox__item')
      .filter({ has: page.locator('.inbox-row__mark[aria-label="Slack"]') })
      .filter({ hasText: 'design' });
  const favoriteDesign = (page: Page) =>
    page.getByTestId('chat-favorite-list').locator('a.chat-rail-row').filter({ hasText: 'design' });
  const showChatRail = (page: Page) => expect(page.locator('aside.sidebar .chat-rail-body')).toBeVisible();

  try {
    let page = await launch();
    await connectSlackDefault(app!, page, profile);
    const account = slackAccountId(profile, SLACK_ACME);
    await page.evaluate(() => {
      location.hash = '/inbox';
    });
    await settledInboxFixtures(page, ['slack']);
    // The Slack fixture stars #design in Slack; Brief has no star of its own on it.
    expect(n("SELECT count(*) n FROM slack_conversations WHERE conversation_id='C1DESIGN' AND starred=1")).toBe(1);
    expect(n("SELECT count(*) n FROM chat_favorites WHERE kind='conversation'")).toBe(0);

    // The Slack star sets the row's one star control, visible at rest, and #design is a Chat favorite.
    await openInboxFilter(page, 'Starred');
    await expect(starredDesign(page)).toHaveCount(1, { timeout: 30_000 });
    const star = starredDesign(page).getByTestId('inbox-row-star');
    await expect(star).toBeVisible();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await expect(star).toHaveAccessibleName('Remove star');
    await showChatRail(page);
    await expect(favoriteDesign(page)).toHaveCount(1);

    // Remove star: #design leaves Starred and Favorites in Brief; Slack keeps its star and receives nothing.
    await starredDesign(page).hover();
    await star.click();
    await expect(starredDesign(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(favoriteDesign(page)).toHaveCount(0);
    expect(
      n("SELECT count(*) n FROM conversation_star_opt_outs WHERE source='slack' AND conversation_id='C1DESIGN'"),
    ).toBe(1);
    expect(n("SELECT count(*) n FROM slack_conversations WHERE conversation_id='C1DESIGN' AND starred=1")).toBe(1);
    // In All, the channel's control is not set and says that Slack still has its star.
    await setInboxFilter(page, 'Starred', false);
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    // The #design channel's own row: the group DM's "Mockups are in #design" names it too.
    const allDesign = page
      .getByTestId('inbox-list')
      .locator('.brief-inbox__item')
      .filter({ has: page.locator(`[data-inbox-record$=${JSON.stringify(',"native","C1DESIGN"]')}]`) });
    await expect(allDesign).toBeVisible({ timeout: 30_000 });
    await allDesign.hover();
    const unset = allDesign.getByTestId('inbox-row-star');
    await expect(unset).toHaveAttribute('aria-pressed', 'false');
    await expect(unset).toHaveAttribute('title', 'Star · Still starred in Slack');

    // A later Slack check still reports the star; Brief keeps #design out, also after a relaunch. On the browser path
    // a relaunch has no signed-in fixture session, so the check is the one that saving the unchanged selection starts.
    const removedAt = Date.now();
    await page.evaluate(async (accountId) => {
      const picker = await window.brief.getSlackPicker(accountId);
      await window.brief.setSlackSelection(
        accountId,
        picker.rows.map((c) => ({ conversationId: c.conversationId, selected: c.selected })),
      );
    }, account);
    await expect.poll(() => lastSlackSuccess(page), { timeout: 120_000 }).toBeGreaterThan(removedAt);
    expect(n("SELECT count(*) n FROM slack_conversations WHERE conversation_id='C1DESIGN' AND starred=1")).toBe(1);
    await app!.close();
    page = await launch();
    await page.evaluate(() => {
      location.hash = '/inbox';
    });
    await openInboxFilter(page, 'Starred');
    await expect(page.getByText(/^No starred conversations for this selection\./)).toBeVisible({ timeout: 30_000 });
    await expect(starredDesign(page)).toHaveCount(0);
    await showChatRail(page);
    await expect(page.getByTestId('chat-favorite-list').locator('a.chat-rail-row')).toHaveCount(0);
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await page.screenshot({ animations: 'disabled', path: info.outputPath('slack-remove-star-failure.png') });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('slack-remove-star-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=the WS-02 UAT corpus end to end (complete-uat-ws02-inbox-unread-attention D9, uat-matrix I03-e/h):
// Unread lists and counts only unread messages in Inbox (an archived unread Gmail message stays out, still held), its
// head says so, and Mark all read marks only the set it fixed when it started: a message that arrives after it (the
// iMessage stub's later-arrival, brought by the relaunch) stays unread; fails_when=Unread counts the archived message,
// the head copy regresses, or Mark all read (or its relaunch) marks a message outside its snapshot; why_new=REV-34, D9
test('filing corpus: Unread excludes archived unread and Mark all read leaves a later arrival unread', async ({}, info) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, { imessage: true, now: Number(anchor), attachmentsRoot: originals });
  let app: ElectronApplication | undefined;
  const launch = async (scenario: 'default' | 'later-arrival'): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: anchor,
        IMSG_STUB_SCENARIO: scenario,
        IMSG_STUB_ATTACHMENTS_ROOT: originals,
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  /** The ids of one source's Inbox items, paged; with `unread`, only the unread ones (Brief's read state). */
  const inboxIds = async (page: Page, source: 'gmail' | 'imessage', unread = false): Promise<Set<string>> => {
    // The Inbox source list reads one account: the fixture's only one of this source.
    const accountId = (await counts(page)).find((row) => row.source === source)!.accountId;
    const ids = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const p = await stableInboxRead(() =>
        page.evaluate(
          (r) =>
            window.brief.listInboxSource({
              source: r.source,
              accountId: r.accountId,
              limit: 50,
              ...(r.unread ? { unread: true } : {}),
              ...(r.cursor ? { cursor: r.cursor } : {}),
            }),
          { source, accountId, unread, cursor },
        ),
      );
      for (const row of p.rows) ids.add(row.id);
      if (!p.nextCursor) return ids;
      cursor = p.nextCursor;
    }
  };
  try {
    let page = await launch('default');
    // The fixture Gmail web app with the removed gog fixture's default six and filing corpus (task 17.1).
    const filing = filingGmailMessages();
    await connectGoogleFixture(app!, page, profile, undefined, {
      beforeSignIn: async () => {
        await clearFixtureMailbox(app!);
        await addGmailMessages(app!, [...defaultSixGmailMessages(), ...filing]);
      },
    });
    await gmailImportComplete(page);
    if (process.platform !== 'win32') await page.evaluate(() => window.brief.connectConnector('imessage'));
    await settledInboxFixtures(page, process.platform === 'win32' ? ['gmail'] : ['gmail', 'imessage']);

    // 1. The filing corpus is held: the archived unread message too, with its UNREAD label and no INBOX.
    const gmailId = (messageId: string): string =>
      all<{ id: string }>('SELECT record_id id FROM gmail_messages WHERE message_id=?', messageId)[0]!.id;
    // The filing corpus's third message, "Archived invoice".
    const archived = gmailId(filing[2]!.id!);
    expect(
      all<{ label: string }>('SELECT label FROM gmail_message_labels WHERE record_id=? ORDER BY label', archived).map(
        (r) => r.label,
      ),
    ).toEqual(['UNREAD']);
    // 2. Unread counts the 32 unread Inbox messages (two, plus 30), never the archived one, and says what it lists.
    const gmailUnread = async () => sum(await counts(page), 'unread', ['gmail']);
    await expect.poll(gmailUnread, { timeout: 30_000 }).toBe(32);
    const gmailInbox = await inboxIds(page, 'gmail');
    expect(gmailInbox.size).toBeGreaterThanOrEqual(32);
    expect(gmailInbox.has(archived)).toBe(false);
    const gmailUnreadIds = await inboxIds(page, 'gmail', true);
    expect(gmailUnreadIds.size).toBe(32);
    expect(gmailUnreadIds.has(archived)).toBe(false);
    await page.evaluate(() => {
      location.hash = '/inbox/unread?source=gmail&mode=standard';
    });
    // The list-scope line under the title is gone (v1.103): Unread's list holds the 32 conversations, two pages.
    await expect(page.getByTestId('inbox-list').getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.brief-inbox__list-scope')).toHaveCount(0);
    await expect(page.getByTestId('page-label')).toContainText('of 2');

    // 3. Mark all read under All sources fixes its set at invocation; the relaunch below brings a later message.
    // The Gmail address above saved its choice; All sources is chosen in the menu (it has no address of its own).
    await choose(page, /^All sources/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?mode=standard$/);
    await expect(page.getByTestId('inbox-list').getByTestId('inbox-row').first()).toBeVisible();
    const before = await counts(page);
    const unreadBefore = sum(before, 'unread');
    expect(unreadBefore).toBeGreaterThan(32);
    await page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read', exact: true }).click();
    await expect.poll(() => n('SELECT count(*) n FROM chat_mark_read_jobs'), { timeout: 30_000 }).toBe(1);
    const job = all<{ id: string; total: number }>('SELECT id,total FROM chat_mark_read_jobs')[0]!;
    expect(job.total).toBe(unreadBefore);
    await app!.close();
    if (process.platform === 'win32')
      await appendRetainedMessageFixture(profile, { now: Number(anchor), attachmentsRoot: originals });
    page = await launch('later-arrival');
    await expect
      .poll(() => n("SELECT count(*) n FROM imessage_messages WHERE guid='FX-LATE-0001'"), { timeout: 90_000 })
      .toBe(1);
    const late = all<{ id: string }>("SELECT record_id id FROM imessage_messages WHERE guid='FX-LATE-0001'")[0]!.id;
    // The arrival is outside the job's set, and stays unread whatever the job did.
    expect(n('SELECT count(*) n FROM chat_mark_read_records WHERE job_id=? AND record_id=?', job.id, late)).toBe(0);
    const state = all<{ state: string }>('SELECT state FROM chat_mark_read_jobs WHERE id=?', job.id)[0]!.state;
    // Finished before the relaunch, or paused by it (nothing resumes a job): its marks are truthful either way.
    expect(['complete', 'paused']).toContain(state);
    const unreadNow = new Set([...(await inboxIds(page, 'gmail', true)), ...(await inboxIds(page, 'imessage', true))]);
    expect(unreadNow.has(late)).toBe(true);
    const marked = all<{ id: string; done: number }>(
      'SELECT record_id id,done FROM chat_mark_read_records WHERE job_id=?',
      job.id,
    );
    // A marked record is read; one the job had not reached yet keeps its unread state.
    for (const { id, done } of marked) expect(unreadNow.has(id), id).toBe(done === 0);
    if (state === 'complete') {
      expect((await counts(page)).find((row) => row.source === 'imessage')!.unread).toBe(1);
      expect(await gmailUnread()).toBe(0);
    }
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('inbox-filing-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('inbox-filing-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=under Unread a chosen Messages conversation stays on page 1, drawn read, while its conversation read
// job finishes and the committed change re-reads the list, until Refresh (inbox-membership "A read chat conversation
// stays while its read job finishes", "Refresh removes the read row"); fails_when=a change-driven re-read drops the
// chosen row, the row keeps unread weight, the total or count does not drop, the reader switches, or Refresh keeps it;
// why_new=BUG-004 (fix-unread-held-row-and-approval-card)
test('Unread keeps a read iMessage conversation until Refresh', async ({}, info) => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, { imessage: true, now: Number(anchor), attachmentsRoot: originals });
  let app: ElectronApplication | undefined;
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: anchor,
        IMSG_STUB_ATTACHMENTS_ROOT: originals,
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    if (process.platform !== 'win32') {
      await page.evaluate(() => window.brief.connectConnector('imessage'));
      await settledInboxFixtures(page, ['imessage']);
    }
    const imessageUnread = async () => sum(await counts(page), 'unread', ['imessage']);
    await expect.poll(imessageUnread, { timeout: 30_000 }).toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/inbox/unread?source=imessage&mode=standard';
    });
    const list = page.getByTestId('inbox-list');
    await expect(list.getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });
    // The first listed unread conversation, as main lists it.
    const listed = await stableInboxRead(() =>
      page.evaluate(() =>
        window.brief.listInboxConversations({ source: 'imessage', mode: 'standard', unread: true, limit: 25 }),
      ),
    );
    const chosen = listed.rows[0]!;
    expect(chosen.unreadCount, 'the chosen conversation holds unread messages').toBeGreaterThan(0);
    const row = list.locator(`[data-inbox-record=${JSON.stringify(chosen.key)}]`);
    await expect(row).toHaveAttribute('data-unread', 'true');
    const others = listed.rows
      .slice(1, 3)
      .map((other) => list.locator(`[data-inbox-record=${JSON.stringify(other.key)}]`));
    for (const other of others) await expect(other).toHaveAttribute('data-unread', 'true');
    // The list-scope line that showed the total is gone (v1.103); the total is main's Unread read.
    await expect(page.locator('.brief-inbox__list-scope')).toHaveCount(0);
    const conversationTotal = async () =>
      (
        await stableInboxRead(() =>
          page.evaluate(() =>
            window.brief.listInboxConversations({ source: 'imessage', mode: 'standard', unread: true, limit: 25 }),
          ),
        )
      ).conversationCount;
    await expect.poll(conversationTotal).toBe(listed.conversationCount);
    const unreadBefore = await imessageUnread();
    const jobsBefore = n("SELECT count(*) n FROM chat_mark_read_jobs WHERE state='complete'");

    await row.click();
    await expect(row).not.toHaveAttribute('data-unread', 'true', { timeout: 500 });
    await expect(page.getByTestId('inbox-reader-bar')).toBeVisible();
    // The conversation's read job finishes and its committed change re-reads the counts and page 1.
    await expect
      .poll(() => n("SELECT count(*) n FROM chat_mark_read_jobs WHERE state='complete'"), { timeout: 30_000 })
      .toBe(jobsBefore + 1);
    await expect.poll(imessageUnread).toBe(unreadBefore - chosen.unreadCount);
    await expect.poll(conversationTotal).toBe(listed.conversationCount - 1);
    // The row stays where it was, drawn read; the others are unchanged and the reader keeps the chosen conversation.
    await expect(row).toBeVisible();
    await expect(row).not.toHaveAttribute('data-unread', 'true');
    await expect(list.getByTestId('inbox-row').nth(0)).toHaveAttribute('data-inbox-record', chosen.key);
    for (const other of others) await expect(other).toHaveAttribute('data-unread', 'true');
    await expect(page).toHaveURL(new RegExp(`record=${encodeURIComponent(chosen.targetId)}`));
    await expect(page.getByTestId('inbox-reader-bar')).toBeVisible();

    // Refresh reads the list again: the conversation no longer appears in Unread.
    await refreshInbox(page);
    await expect(row).toHaveCount(0);
    await expect.poll(conversationTotal).toBe(listed.conversationCount - 1);
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('inbox-held-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('inbox-held-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=a row's read action marks a mail thread and a chat conversation in Brief only, moves the sidebar count
// at once, keeps the row in place and opens nothing (harmonize-inbox-view-controls D7, "Mark a mail thread read from the
// row"); fails_when=the action opens the reader, writes a provider flag, or the count does not follow; why_new=5.4
test('row read actions mark a mail thread and a chat in Brief only, without opening them', async ({}, info) => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, { imessage: true, now: Number(anchor), attachmentsRoot: originals });
  let app: ElectronApplication | undefined;
  const n = (sql: string): number => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return (db.prepare(sql).get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  try {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: fixtureEnv(profile, originals) });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    const sources = process.platform === 'win32' ? (['gmail'] as const) : (['gmail', 'imessage'] as const);
    await connectSources(app!, page, profile, sources);
    await settledInboxFixtures(page, [...sources]);
    const unreadOf = async (source: string) => sum(await counts(page), 'unread', [source]);
    const providerUnread = () => n('SELECT count(*) n FROM gmail_messages WHERE provider_unread=1');
    const providerBefore = providerUnread();

    // Mail: Mark as unread on a read Gmail thread, then Mark as read reads it back, all in Brief.
    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail&mode=standard';
    });
    const list = page.getByTestId('inbox-list');
    const listed = await stableInboxRead(() =>
      page.evaluate(() => window.brief.listInboxConversations({ source: 'gmail', mode: 'standard', limit: 25 })),
    );
    const thread = listed.rows.find((r) => r.unreadCount === 0)!;
    expect(thread, 'a read Gmail thread').toBeTruthy();
    const row = list.locator(`[data-inbox-record=${JSON.stringify(thread.key)}]`);
    const action = page.getByTestId('inbox-row-read');
    const gmailBefore = await unreadOf('gmail');
    await openInboxMore(page, row);
    await expect(action).toHaveAccessibleName('Mark as unread');
    await action.click();
    await expect(row).toHaveAttribute('data-unread', 'true');
    await expect.poll(() => unreadOf('gmail')).toBe(gmailBefore + 1);
    await openInboxMore(page, row);
    await expect(action).toHaveAccessibleName('Mark as read');
    await action.click();
    await expect(row).not.toHaveAttribute('data-unread', 'true');
    await expect.poll(() => unreadOf('gmail')).toBe(gmailBefore);
    await expect(page).not.toHaveURL(/record=/);
    expect(providerUnread(), 'no Gmail label changes').toBe(providerBefore);

    if (process.platform !== 'win32') {
      // Chat: Mark as read on an Unread iMessage row reads the conversation through its Mark read job; the row stays.
      await page.evaluate(() => {
        location.hash = '/inbox/unread?source=imessage&mode=standard';
      });
      const chats = await stableInboxRead(() =>
        page.evaluate(() =>
          window.brief.listInboxConversations({ source: 'imessage', mode: 'standard', unread: true, limit: 25 }),
        ),
      );
      const chat = chats.rows[0]!;
      const chatRow = list.locator(`[data-inbox-record=${JSON.stringify(chat.key)}]`);
      const before = await unreadOf('imessage');
      await (await openInboxMore(page, chatRow)).getByTestId('inbox-row-read').click();
      await expect(chatRow).not.toHaveAttribute('data-unread', 'true');
      await expect.poll(() => unreadOf('imessage'), { timeout: 30_000 }).toBe(before - chat.unreadCount);
      await expect(chatRow).toBeVisible();
      await expect(page).not.toHaveURL(/record=/);
    }
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('row-read-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('row-read-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=Oldest first orders every page of All, with no conversation twice or missing, and is saved in the
// profile (inbox-filters "All and Unread lists can be sorted", scenario "Oldest first across pages"); fails_when=the
// menu orders only page 1, a page repeats or skips a conversation, or the choice is not saved; why_new=7.2
test('Sort: Oldest first across pages', async ({}, info) => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    logs: string[] = [];
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    await connectSources(app!, page, profile, ['gmail']);
    await settledInboxFixtures(page, ['gmail']);
    // Test-only seed: 60 more Gmail conversations in Inbox, each older than every fixture message, the oldest first.
    const db = new Database(join(profile, 'brief.db'));
    try {
      const message = db.prepare('SELECT * FROM gmail_messages LIMIT 1').get() as Record<string, unknown>;
      const record = db.prepare('SELECT * FROM source_records WHERE id=?').get(message.record_id) as Record<
        string,
        unknown
      >;
      const insert = (table: string, row: Record<string, unknown>) =>
        db
          .prepare(
            `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
              .map((k) => '@' + k)
              .join(',')})`,
          )
          .run(row);
      db.transaction(() => {
        for (let i = 0; i < 60; i++) {
          const id = `sort-oldest-${String(i).padStart(2, '0')}`;
          insert('source_records', { ...record, id, native_key: id });
          insert('gmail_messages', {
            ...message,
            record_id: id,
            message_id: id,
            thread_id: id,
            title: `Sort order ${String(i).padStart(2, '0')}`,
            normalized_title: `Sort order ${String(i).padStart(2, '0')}`,
            timestamp: olderFixtureStart + i * 60_000,
          });
          db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)').run(id, 'INBOX');
        }
      })();
    } finally {
      db.close();
    }
    // Main's Oldest first order of All, every page in one snapshot.
    const expected = await stableInboxRead(() =>
      page.evaluate(async () => {
        const keys: string[] = [];
        let cursor: string | undefined;
        let total = 0;
        do {
          const result = await window.brief.listInboxConversations({
            mode: 'standard',
            unread: false,
            sort: 'oldest',
            limit: 25,
            ...(cursor ? { cursor } : {}),
          });
          total = result.conversationCount;
          keys.push(...result.rows.map((row) => row.key));
          cursor = result.nextCursor ?? undefined;
        } while (cursor);
        return { keys, total };
      }),
    );
    expect(expected.total, 'All holds at least 60 conversations').toBeGreaterThanOrEqual(60);
    expect(expected.keys).toHaveLength(expected.total);

    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    const list = page.getByTestId('inbox-list');
    await expect(list.getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });
    const sort = page.getByTestId('inbox-sort');
    await expect(sort).toHaveAccessibleName('Sort: Newest');
    await sort.click();
    await page.getByRole('menuitemradio', { name: 'Oldest', exact: true }).click();
    await expect(sort).toHaveAccessibleName('Sort: Oldest');
    await expect.poll(() => page.evaluate(async () => (await window.brief.inboxNavigation()).sort)).toBe('oldest');

    const label = page.getByTestId('page-label');
    const pages = Math.ceil(expected.total / 25);
    const shown: string[] = [];
    for (let n = 1; n <= pages; n++) {
      if (n > 1) await page.getByTestId('page-next').click();
      await expect(label).toContainText(`Page ${n} of ${pages}`);
      const from = (n - 1) * 25;
      const want = expected.keys.slice(from, from + 25);
      const records = list.locator('[data-inbox-record]');
      await expect
        .poll(() => records.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-inbox-record'))))
        .toEqual(want);
      if (n === 1) await expect(records.first()).toContainText('Sort order 00');
      shown.push(...want);
    }
    expect(new Set(shown).size, 'no conversation twice').toBe(shown.length);
    expect(shown, 'no conversation missing').toEqual(expected.keys);
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('sort-oldest-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('sort-oldest-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Exact-message stars (complete-uat-ws03-chat-threads-stars, message-stars): two WhatsApp messages starred in Brief
// stay starred across a relaunch, independent of the chat's favorite, and Starred lists their conversation once with
// its starred messages. WhatsApp stars are Only in Brief; nothing is sent.
test('two starred WhatsApp messages persist across relaunch, independent of the chat favorite', async ({}, info) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const logs: string[] = [];
  let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
  const launch = async (): Promise<Page> => {
    const env = {
      ...process.env,
      BRIEF_WHATSAPP_FIXTURE: '1',
    };
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
    if ('process' in app) {
      app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
      app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    }
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1600, height: 960 });
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  try {
    let page = await launch();
    // The fixture WhatsApp Web (task 17.8): its pairing, then its first check holds Ana's chat. In WhatsApp the user
    // starred Ana's older question (ANA1), which is not one of the 2 newest messages.
    const running = app as ElectronApplication;
    await connectWhatsappFixtureWith(running, page, profile, [], () =>
      whatsappFixture(running).star(ANA_PAGE, 'ANA1', true),
    );
    await go(page, '/');
    await settledInboxFixtures(page, ['whatsapp']);
    // Ana's chat and its two newest messages.
    const chat = all<{ accountId: string; jid: string }>(
      `SELECT m.account_id accountId,m.chat_jid jid FROM whatsapp_messages m WHERE m.chat_jid=? LIMIT 1`,
      ANA,
    )[0]!;
    const ids = all<{ id: string }>(
      `SELECT m.record_id id FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
       WHERE r.state='live' AND m.deleted_at IS NULL AND m.account_id=? AND m.chat_jid=?
       ORDER BY m.timestamp DESC, m.record_id DESC LIMIT 2`,
      chat.accountId,
      chat.jid,
    ).map((r) => r.id);
    expect(ids).toHaveLength(2);
    const conversation = { source: 'whatsapp' as const, accountId: chat.accountId, nativeConversationId: chat.jid };
    const openChat = async (p: Page) => {
      await go(p, conversationHref(conversation, ids[0]!));
      await expect(p.locator(`[data-chat-record="${ids[0]}"]`)).toBeVisible({ timeout: 30_000 });
    };
    const starOf = (p: Page, id: string) =>
      p.locator(`[data-chat-record="${id}"]`).getByRole('button', { name: 'Star', exact: true });
    await openChat(page);
    for (const id of ids) {
      await page.locator(`[data-chat-record="${id}"]`).hover();
      await expect(starOf(page, id)).toHaveAttribute('title', /Only in Brief/);
      await starOf(page, id).click();
      await expect(starOf(page, id)).toHaveAttribute('aria-pressed', 'true');
    }
    await expect
      .poll(() => all<{ id: string; sync: string }>('SELECT record_id id,sync FROM message_stars ORDER BY record_id'))
      .toEqual([...ids].sort().map((id) => ({ id, sync: 'local' })));
    // Favorite and then unfavorite the chat: the message stars follow only their own actions.
    await page.getByRole('button', { name: 'Add favorite', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove favorite', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Remove favorite', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Add favorite', exact: true })).toBeVisible();
    expect(all('SELECT record_id FROM message_stars')).toHaveLength(2);

    await app?.close();
    page = await launch();
    await openChat(page);
    for (const id of ids) await expect(starOf(page, id)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Add favorite', exact: true })).toBeVisible();
    // No other held message is starred in Brief.
    expect(all<{ id: string }>('SELECT record_id id FROM message_stars ORDER BY record_id').map((r) => r.id)).toEqual(
      [...ids].sort(),
    );
    // Starred lists the conversation once and discloses both messages; each opens the reader at that message.
    await go(page, `/inbox/starred?source=whatsapp&account=${encodeURIComponent(chat.accountId)}`);
    // WhatsApp's own star (Ana's older question) is in the same chat: the row discloses three, newest first, so the
    // second is one of ours.
    const disclosure = page
      .getByTestId('inbox-starred-messages')
      .getByRole('button', { name: /\d+ starred messages$/ });
    await expect(disclosure).toHaveCount(1, { timeout: 30_000 });
    await disclosure.click();
    const listed = page.getByTestId('inbox-starred-message');
    await expect.poll(() => listed.count()).toBe(3);
    await listed.nth(1).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/record=/);
    const opened = new URL(page.url().replace('#/', '/')).searchParams.get('record');
    expect(ids).toContain(opened);
    await expect(page.locator(`[data-chat-record="${opened}"]`).first()).toBeVisible();
  } finally {
    try {
      await info.attach('message-stars-wa-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  }
});

// Delete from Brief of a starred Gmail message removes its message star; Starred no longer lists it, and nothing is
// sent to Gmail by the deletion (the star itself synced to STARRED; Delete from Brief never writes to a provider).
test('Delete from Brief removes a message star', async ({}, info) => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const logs: string[] = [];
  let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  try {
    const env = { ...process.env, BRIEF_GMAIL_FIXTURE: '1' };
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
    if ('process' in app) {
      app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
      app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    }
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1600, height: 960 });
    await connectSources(app as ElectronApplication, page, profile, ['gmail']);
    await settledInboxFixtures(page, ['gmail']);
    // A Gmail message with no STARRED label, so the only star is the Brief one.
    const target = all<{ id: string }>(
      `SELECT g.record_id id FROM gmail_messages g JOIN source_records r ON r.id=g.record_id WHERE r.state='live'
       AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=g.record_id AND l.label='STARRED')
       ORDER BY g.timestamp DESC LIMIT 1`,
    )[0]!.id;
    await page.evaluate((id) => {
      location.hash = `/inbox?source=gmail&record=${encodeURIComponent(id)}`;
    }, target);
    const message = emailActions(page, target);
    const star = message.getByRole('button', { name: 'Star', exact: true });
    await expect(star).toBeEnabled({ timeout: 30_000 });
    // Gmail stars sync to the STARRED label (WS-03 PR4); the fixture's account allows star sync.
    // The selected message's star in the reader header takes S (unify-inbox-reader-headers D3).
    await expect(star).toHaveAttribute('title', 'Star (S)');
    await message.hover();
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
    await expect
      // The browser path writes the star through Gmail's page: allow it the time e2e/gmail-stars.spec.ts allows.
      .poll(() => all<{ sync: string }>('SELECT sync FROM message_stars WHERE record_id=?', target), {
        timeout: 40_000,
      })
      .toEqual([{ sync: 'synced' }]);
    // Each label change that reached the fixture Gmail web app (e2e/gmail-stars.spec.ts).
    const starWrites = () =>
      app!.evaluate(() => [
        ...(
          globalThis as unknown as { __briefBrowserFixture: { gmail: { labelChanges(): readonly string[] } } }
        ).__briefBrowserFixture.gmail.labelChanges(),
      ]);
    const written = await starWrites();
    expect(written).toHaveLength(1);
    const starredRecords = async () =>
      (
        await page.evaluate(() =>
          window.brief.inboxStarred({ choice: { kind: 'source', source: 'gmail', accountId: null }, limit: 50 }),
        )
      ).rows;
    const listedBefore = await starredRecords();
    const group = listedBefore.find((row) => row.starredMessageCount > 0 && row.targetId === target);
    expect(group, 'Starred lists the starred message').toBeTruthy();

    const preview = await page.evaluate((recordId) => window.brief.sourceRecordDeletePreview({ recordId }), target);
    expect(preview).not.toBeNull();
    await page.evaluate((p) => window.brief.sourceRecordDelete({ recordId: p.recordId, token: p.token }), preview!);
    await expect
      .poll(
        async () =>
          (await page.evaluate((recordId) => window.brief.sourceRecordPurgeProgress({ recordId }), target))?.status,
        { timeout: 60_000 },
      )
      .toBe('complete');
    expect(all('SELECT 1 FROM message_stars WHERE record_id=?', target)).toHaveLength(0);
    expect(all("SELECT 1 FROM inbox_mail_stars WHERE identity_kind='record' AND identity_id=?", target)).toHaveLength(
      0,
    );
    expect((await starredRecords()).some((row) => row.targetId === target)).toBe(false);
    // Delete from Brief sends Gmail nothing.
    expect(await starWrites()).toEqual(written);
  } finally {
    try {
      await info.attach('message-stars-purge-main-log', {
        body: logs.join('').slice(-40_000),
        contentType: 'text/plain',
      });
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  }
});

// Value: protects=the People filter end to end on an owned profile (harmonize-inbox-view-controls 8.4; inbox-filters
// "The People filter narrows the list to one Contact"): the picker's name search, the address, the list and its head
// under Email only, the sidebar counts, Mark all read withheld on Unread, and the filter cleared with a notice when the
// chosen Contact is deleted; fails_when=the list is not main's People list, the head leaves the Contact out, the sidebar
// counts follow the filter, Mark all read shows under People, or a deleted Contact keeps filtering; why_new=8.4
test('People: Anna by email only, Mark all read withheld, Contact deleted while chosen', async ({}, info) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  // Messages joins on macOS, so Email only has a conversation of Anna's to leave out.
  const sources = (process.platform === 'win32' ? ['gmail'] : ['gmail', 'imessage']) as Array<'gmail' | 'imessage'>;
  let app: ElectronApplication | undefined;
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  try {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: fixtureEnv(profile, originals) });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    await connectSources(app!, page, profile, sources);
    await settledInboxFixtures(page, sources);
    // A created Contact (only a created one can be deleted) sharing the Gmail fixture's Bob Chen address and the
    // Messages fixture's first chat number.
    const { contactId } = await page.evaluate(() =>
      window.brief.createContact({
        name: 'Anna Lindqvist',
        identities: [
          { kind: 'email', value: 'bob@icloud.com', placement: 'share' },
          { kind: 'phone', value: '+14155551234', placement: 'share' },
        ],
      }),
    );
    // Main's lists, each in one snapshot: All and Email only under Anna, and Email only without her.
    const main = () =>
      stableInboxRead(() =>
        page.evaluate(async (id) => {
          const read = (scope: object) =>
            window.brief.listInboxConversations({ mode: 'standard', unread: false, limit: 25, ...scope });
          const [all, email, unfiltered] = await Promise.all([
            read({ contactId: id }),
            read({ group: 'email', contactId: id }),
            read({ group: 'email' }),
          ]);
          return {
            sources: all.rows.map((row) => row.conversation.source),
            email: email.rows.map((row) => row.key),
            emailTargets: email.rows.map((row) => row.targetId),
            emailTotal: email.conversationCount,
            unfiltered: unfiltered.rows.map((row) => row.key),
          };
        }, contactId),
      );
    const expected = await main();
    // Anna's mail threads (the Gmail fixture's Bob Chen threads), fewer than Email only holds without her.
    expect(expected.email.length, "Anna's Gmail threads").toBeGreaterThan(0);
    expect(expected.emailTotal).toBe(expected.email.length);
    expect(expected.unfiltered.length).toBeGreaterThan(expected.email.length);
    if (sources.includes('imessage')) expect(expected.sources).toContain('imessage');
    const list = page.getByTestId('inbox-list');
    const records = list.locator('[data-inbox-record]');
    const shown = () => records.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-inbox-record')));
    const people = page.getByTestId('inbox-people');
    const scopeLine = page.locator('.brief-inbox__list-scope');
    const hash = () => page.evaluate(() => location.hash);
    const choosePerson = async (name: string) => {
      await people.click();
      if (name !== 'Everyone') await page.getByLabel('Search people').fill('Anna');
      await page.getByTestId('inbox-people-option').filter({ hasText: name }).click();
    };

    await test.step("Anna's conversations by email only", async () => {
      await go(page, '/inbox?mode=standard');
      await expect(list.getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });
      // Use the keyboard on this wide fixture window. The desktop tests also exercise the pointer trigger.
      await page.getByTestId('inbox-sources').press('Enter');
      await page
        .getByTestId('inbox-check-card')
        .getByRole('button', { name: /^Email only/ })
        .click();
      const sidebar = sum(await counts(page), 'all');
      await choosePerson('Anna Lindqvist');
      await expect.poll(hash).toContain(`contact=${encodeURIComponent(contactId)}`);
      await expect.poll(shown).toEqual(expected.email);
      await expect(scopeLine).toHaveCount(0);
      await expect(page.getByTestId('inbox-sources')).toContainText('Email only');
      await expect(people).toHaveAccessibleName('People: Anna Lindqvist');
      await expect(people).toHaveClass(/brief-inbox__filter--active/);
      await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 2 active');
      // The sidebar's counts do not follow the People filter.
      expect(sum(await counts(page), 'all')).toBe(sidebar);
    });

    await test.step('Mark all read is withheld', async () => {
      // One of Anna's mail messages unread in Brief, so Email only holds an unread message and Unread offers Mark all read.
      await page.evaluate((id) => window.brief.setRecordRead(id, false), expected.emailTargets[0]!);
      await expect.poll(async () => sum(await counts(page), 'unread', EMAIL)).toBeGreaterThan(0);
      await setInboxFilter(page, 'Unread', true);
      await page.getByRole('tab', { name: 'Standard', exact: true }).click();
      await expect.poll(hash).toMatch(new RegExp(`^#/inbox/unread\\?.*contact=${encodeURIComponent(contactId)}`));
      await expect(page.getByTestId('inbox-list-head')).toBeVisible();
      await expect.poll(shown).toContain(expected.email[0]);
      await expect(page.getByTestId('inbox-mark-all-read')).toHaveCount(0);
      await choosePerson('Everyone');
      await expect.poll(hash).not.toContain('contact=');
      await expect(
        page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read' }),
      ).toBeVisible();
    });

    await test.step('Contact deleted while chosen', async () => {
      await go(page, `/inbox?contact=${encodeURIComponent(contactId)}&mode=standard`);
      await expect.poll(shown).toEqual(expected.email);
      const revision = await page.evaluate(
        async (id) => (await window.brief.getContact(id))?.detailsRevision,
        contactId,
      );
      expect(revision).toBeTruthy();
      await page.evaluate(([id, rev]) => window.brief.deleteContact(id!, rev!), [contactId, revision]);
      await expect(page.getByTestId('inbox-people-notice')).toHaveText(
        'The chosen Contact is no longer available. The People filter is cleared.',
      );
      await expect.poll(hash).not.toContain('contact=');
      await expect(people).toHaveAccessibleName('People');
      await expect.poll(shown).toEqual(expected.unfiltered);
    });
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('people-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('people-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=the Attachments filter end to end on an owned profile (harmonize-inbox-view-controls 9.2;
// inbox-filters "The Attachments filter narrows the list to conversations with attachments" and "Narrowing filter
// withholds Mark all read"): the toggle, the address, main's filtered list and its head under All sources, the
// sidebar counts, and Mark all read withheld on Unread until the filter is off; fails_when=the list is not main's
// Attachments list, the head leaves the filter out, the sidebar counts follow it, or Mark all read shows under it;
// why_new=9.2
test('Attachments: mail with attachments, Mark all read withheld', async ({}, info) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  // Messages joins on macOS: its fixture chats carry files, so the filtered list is not empty there.
  const sources = (process.platform === 'win32' ? ['gmail'] : ['gmail', 'imessage']) as Array<'gmail' | 'imessage'>;
  let app: ElectronApplication | undefined;
  const go = (page: Page, hash: string) =>
    page.evaluate((h) => {
      location.hash = h;
    }, hash);
  try {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: fixtureEnv(profile, originals) });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    await connectSources(app!, page, profile, sources);
    await settledInboxFixtures(page, sources);
    // Main's lists, in one snapshot: All sources with and without Attachments.
    const main = () =>
      stableInboxRead(() =>
        page.evaluate(async () => {
          const read = (scope: object) =>
            window.brief.listInboxConversations({ mode: 'standard', unread: false, limit: 25, ...scope });
          const [filtered, unfiltered] = await Promise.all([read({ attachments: true }), read({})]);
          return {
            keys: filtered.rows.map((row) => row.key),
            targets: filtered.rows.map((row) => row.targetId),
            total: filtered.conversationCount,
            messages: filtered.messageCount,
            unfiltered: unfiltered.rows.map((row) => row.key),
          };
        }),
      );
    const expected = await main();
    if (sources.includes('imessage')) expect(expected.keys.length, 'conversations with a file').toBeGreaterThan(0);
    expect(expected.total).toBe(expected.keys.length);
    expect(expected.unfiltered.length).toBeGreaterThan(expected.keys.length);
    const list = page.getByTestId('inbox-list');
    const records = list.locator('[data-inbox-record]');
    const shown = () => records.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-inbox-record')));
    const toggle = page.getByTestId('inbox-attachments');
    const scopeLine = page.locator('.brief-inbox__list-scope');
    const hash = () => page.evaluate(() => location.hash);

    await test.step('Mail with attachments', async () => {
      await go(page, '/inbox?mode=standard');
      await expect(list.getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });
      const sidebar = sum(await counts(page), 'all');
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await toggle.click();
      await expect.poll(hash).toContain('attachments=1');
      await expect(toggle).toHaveAttribute('aria-pressed', 'true');
      await expect(toggle).toHaveClass(/brief-inbox__filter--active/);
      await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 1 active');
      if (expected.keys.length) {
        await expect.poll(shown).toEqual(expected.keys);
        await expect(scopeLine).toHaveCount(0);
      } else {
        await expect(list.locator('.brief-inbox__empty')).toHaveText(
          'No conversations with attachments for this selection.',
        );
      }
      // The sidebar's counts do not follow the Attachments filter.
      expect(sum(await counts(page), 'all')).toBe(sidebar);
    });

    await test.step('Narrowing filter withholds Mark all read', async () => {
      // A message unread in Brief, so Unread offers Mark all read without the filter.
      const unreadTarget = expected.targets[0] ?? null;
      if (unreadTarget) await page.evaluate((id) => window.brief.setRecordRead(id, false), unreadTarget);
      await expect.poll(async () => sum(await counts(page), 'unread')).toBeGreaterThan(0);
      await setInboxFilter(page, 'Unread', true);
      await page.getByRole('tab', { name: 'Standard', exact: true }).click();
      await expect.poll(hash).toMatch(/^#\/inbox\/unread\?.*attachments=1/);
      await expect(page.getByTestId('inbox-list-head')).toBeVisible();
      if (unreadTarget) await expect.poll(shown).toContain(expected.keys[0]);
      await expect(page.getByTestId('inbox-mark-all-read')).toHaveCount(0);
      await toggle.click();
      await expect.poll(hash).not.toContain('attachments=');
      await expect(toggle).toHaveAttribute('aria-pressed', 'false');
      await expect(
        page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read' }),
      ).toBeVisible();
    });
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('attachments-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('attachments-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

/**
 * Test-only seed: `copies` more Gmail conversations in Inbox, each a copy of the held message titled `title` with its
 * own record, thread and title (`<prefix> NN`), older than every fixture message. The copies keep the original's
 * participant identifiers, so the Contacts that hold its sender take part in them.
 */
function seedGmailCopies(profile: string, title: string, prefix: string, copies: number): void {
  const db = new Database(join(profile, 'brief.db'));
  try {
    const message = db.prepare('SELECT * FROM gmail_messages WHERE title=? LIMIT 1').get(title) as Record<
      string,
      unknown
    >;
    expect(message, `the fixture message "${title}"`).toBeTruthy();
    const record = db.prepare('SELECT * FROM source_records WHERE id=?').get(message.record_id) as Record<
      string,
      unknown
    >;
    const parties = db
      .prepare('SELECT * FROM source_participant_identifiers WHERE record_id=?')
      .all(message.record_id) as Array<Record<string, unknown>>;
    const insert = (table: string, row: Record<string, unknown>) =>
      db
        .prepare(
          `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
            .map((k) => '@' + k)
            .join(',')})`,
        )
        .run(row);
    db.transaction(() => {
      for (let i = 0; i < copies; i++) {
        const id = `${prefix.toLowerCase().replace(/\W+/g, '-')}-${String(i).padStart(2, '0')}`;
        insert('source_records', { ...record, id, native_key: id });
        insert('gmail_messages', {
          ...message,
          record_id: id,
          message_id: id,
          thread_id: id,
          title: `${prefix} ${String(i).padStart(2, '0')}`,
          normalized_title: `${prefix} ${String(i).padStart(2, '0')}`,
          timestamp: olderFixtureStart + i * 60_000,
        });
        db.prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'INBOX')").run(id);
        for (const party of parties) insert('source_participant_identifiers', { ...party, record_id: id });
      }
    })();
  } finally {
    db.close();
  }
}

// Value: protects=the View selector's history, the Attention settings entry in the People popup and the saved Unread
// order (compact-inbox-density-and-controls 7.2; inbox-filters "Choose a view in the toolbar" and "Saved Unread first on
// Unread"; inbox-attention "Open settings from the People popup"); fails_when=a view chosen in the toolbar loses Back,
// the page or the selected item, Attention settings… changes the People choice or the Filters count or loses Back, or
// Unread opens in the saved Unread order; why_new=7.2
test('View selector keeps history, Attention settings returns with Back, and Unread keeps Newest', async ({}, info) => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    logs: string[] = [];
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectSources(app!, page, profile, ['gmail']);
    await settledInboxFixtures(page, ['gmail']);
    // Two pages of All, and one starred conversation so Starred has a list to focus.
    seedGmailCopies(profile, 'Lunch?', 'History page', 30);
    {
      const db = new Database(join(profile, 'brief.db'));
      try {
        db.prepare(
          "INSERT OR IGNORE INTO gmail_message_labels(record_id,label) SELECT record_id,'STARRED' FROM gmail_messages WHERE title='Q3 launch sync'",
        ).run();
      } finally {
        db.close();
      }
    }
    const label = page.getByTestId('page-label');
    const back = page.getByRole('button', { name: /^Back to / });
    const view = page.getByTestId('inbox-view');
    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    const list = page.getByTestId('inbox-list');
    await expect(list.getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('page-next').click();
    await expect(label).toHaveAttribute('data-page', '2');
    const picked = list.getByTestId('inbox-row').nth(2);
    const pickedId = await picked.getAttribute('data-inbox-record');
    await picked.click();
    await expect(page).toHaveURL(/record=/);
    const place = page.url();
    const selected = list.locator(`[data-inbox-record=${JSON.stringify(pickedId)}]`);
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    const filtersBefore = await page.getByTestId('inbox-filters-toggle').textContent();

    await test.step('View selector keeps history', async () => {
      await chooseInboxView(page, 'Threads');
      await expect(page).toHaveURL(/#\/inbox\/threads$/);
      // Focus lands in the list, not on the View selector.
      await expect
        .poll(() => page.evaluate(() => !!document.activeElement?.closest('.brief-inbox__list-pane')))
        .toBe(true);
      await expect(page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Threads' })).toBeFocused();
      await back.click();
      await expect(page).toHaveURL(place);
      await openInboxSources(page);
      await expect(view).toHaveAccessibleName('Inbox views: All');
      await page.keyboard.press('Escape');
      await expect(label).toHaveAttribute('data-page', '2');
      await expect(selected).toHaveAttribute('aria-pressed', 'true');
    });

    await test.step('Attention settings from the People popup returns with Back', async () => {
      const popup = await openPeopleFilter(page);
      const settings = popup.getByRole('link', { name: 'Attention settings…' });
      await expect(settings).toBeVisible();
      // The action is pinned above the choices, outside their scroll region.
      await expect(popup.getByTestId('inbox-people-scroll').getByRole('link')).toHaveCount(0);
      const settingsBox = (await settings.boundingBox())!;
      expect(settingsBox.y + settingsBox.height).toBeLessThanOrEqual(
        (await popup.getByTestId('inbox-people-scroll').boundingBox())!.y + 1,
      );
      await settings.click();
      await expect(page).toHaveURL(/#\/contacts\?view=attention$/);
      await expect(page.getByTestId('attention-board')).toBeVisible();
      await back.click();
      await expect(page).toHaveURL(place);
      await expect(page.getByTestId('inbox-people')).toHaveAccessibleName('People');
      await expect(page.getByTestId('inbox-filters-toggle')).toHaveText(filtersBefore!);
      await expect(label).toHaveAttribute('data-page', '2');
      await expect(selected).toHaveAttribute('aria-pressed', 'true');
    });

    await test.step('Saved Unread order on Unread', async () => {
      const sort = page.getByTestId('inbox-sort');
      await expect(sort).toHaveAccessibleName('Sort: Newest');
      await sort.click();
      await expect(page.getByRole('menu', { name: 'Sort' }).getByRole('menuitemradio')).toHaveText([
        /Newest/,
        /Oldest/,
        /Unread/,
      ]);
      await page.getByRole('menuitemradio', { name: 'Unread', exact: true }).click();
      await expect(sort).toHaveAccessibleName('Sort: Unread');
      await expect.poll(() => page.evaluate(async () => (await window.brief.inboxNavigation()).sort)).toBe('unread');
      await setInboxFilter(page, 'Unread', true);
      await expect(sort).toHaveAccessibleName('Sort: Newest');
      await sort.click();
      await expect(page.getByRole('menu', { name: 'Sort' }).getByRole('menuitemradio')).toHaveText([
        /Newest/,
        /Oldest/,
      ]);
      await page.keyboard.press('Escape');
      await setInboxFilter(page, 'Unread', false);
      await expect(sort).toHaveAccessibleName('Sort: Unread');
      expect(await page.evaluate(async () => (await window.brief.inboxNavigation()).sort)).toBe('unread');
    });

    await test.step('a direct reader visit keeps the page beside it when another row opens', async () => {
      await page.goto(place);
      await page.reload();
      await expect(page).toHaveURL(place);
      await expect(label).toHaveAttribute('data-page', '1');
      await page.getByTestId('page-next').click();
      await expect(label).toHaveAttribute('data-page', '2');
      const nextRow = list.locator('[data-inbox-record][aria-pressed="false"]').first();
      const key = await nextRow.getAttribute('data-inbox-record');
      await nextRow.click();
      await expect(label).toHaveAttribute('data-page', '2');
      await expect(list.locator(`[data-inbox-record=${JSON.stringify(key)}]`)).toHaveAttribute('aria-pressed', 'true');
    });
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('view-selector-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('view-selector-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// Value: protects=the Favorites People choice end to end (compact-inbox-density-and-controls D5, 7.2; inbox-filters
// "No Favorites" and "Favorites across pages and sources"): with no Favorites the list is empty with its own text, never
// unfiltered; with Favorites every page is main's Favorites read, a conversation that 2 Favorites share is listed once,
// nothing repeats or goes missing across pages, the list follows a membership change, and the trigger and the list head
// read Favorites; fails_when=Favorites shows the unfiltered list, filters only the shown page, repeats or drops a
// conversation, or keeps a stale list after the Favorites change; why_new=7.2
test('Favorites: no Favorites is an empty list, then Favorites across pages and sources', async ({}, info) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments'),
    logs: string[] = [];
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  // Messages joins on macOS, so Bob's Favorite conversations span two sources there.
  const sources = (process.platform === 'win32' ? ['gmail'] : ['gmail', 'imessage']) as Array<'gmail' | 'imessage'>;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: fixtureEnv(profile, originals) });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    await connectSources(app!, page, profile, sources);
    await settledInboxFixtures(page, sources);
    // Bob Chen's "Lunch?" 30 more times: Favorites then fill more than one page.
    seedGmailCopies(profile, 'Lunch?', 'Favorite lunch', 30);
    const list = page.getByTestId('inbox-list');
    const records = list.locator('[data-inbox-record]');
    const shown = () => records.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-inbox-record')));
    const people = page.getByTestId('inbox-people');
    const scopeLine = page.locator('.brief-inbox__list-scope');
    const hash = () => page.evaluate(() => location.hash);
    const noFavorites = page.getByText('No conversations with a Favorite for this selection.', { exact: true });
    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    await expect(list.getByTestId('inbox-row').first()).toBeVisible({ timeout: 30_000 });

    await test.step('No Favorites is an empty list', async () => {
      const popup = await openPeopleFilter(page);
      await popup.getByTestId('inbox-people-option').filter({ hasText: 'Favorites' }).click();
      await expect.poll(hash).toContain('people=favorites');
      await expect(people).toHaveAccessibleName('People: Favorites');
      await expect(people).toHaveClass(/brief-inbox__filter--active/);
      await expect(page.getByTestId('inbox-filters-toggle')).toHaveAccessibleName('Filters, 1 active');
      await expect(noFavorites).toBeVisible();
      await expect(list.getByTestId('inbox-row')).toHaveCount(0);
    });

    await test.step('Favorites across pages and sources', async () => {
      // Three Favorites: Anna and Carol share "Contract draft"; Bob writes by Gmail and, on macOS, by Messages.
      await page.evaluate(async () => {
        const make = async (name: string, identities: Array<{ kind: 'email' | 'phone'; value: string }>) => {
          const { contactId } = await window.brief.createContact({
            name,
            identities: identities.map((identity) => ({ ...identity, placement: 'share' as const })),
          });
          await window.brief.setChatFavorite({ kind: 'contact', contactId }, true);
        };
        await make('Fav Anna', [{ kind: 'email', value: 'anna@example.com' }]);
        await make('Fav Carol', [{ kind: 'email', value: 'carol@partner.example' }]);
        await make('Fav Bob', [
          { kind: 'email', value: 'bob@icloud.com' },
          { kind: 'phone', value: '+14155551234' },
        ]);
      });
      // Main's Favorites read of All, every page in one snapshot.
      const expected = await stableInboxRead(() =>
        page.evaluate(async () => {
          const keys: string[] = [];
          const sources: string[] = [];
          let cursor: string | undefined;
          let total = 0;
          do {
            const result = await window.brief.listInboxConversations({
              mode: 'standard',
              unread: false,
              favorites: true,
              limit: 25,
              ...(cursor ? { cursor } : {}),
            });
            total = result.conversationCount;
            keys.push(...result.rows.map((row) => row.key));
            sources.push(...result.rows.map((row) => row.conversation.source));
            cursor = result.nextCursor ?? undefined;
          } while (cursor);
          return { keys, total, sources: [...new Set(sources)].sort() };
        }),
      );
      expect(expected.total, 'Favorites fill more than one page').toBeGreaterThan(25);
      expect(expected.keys).toHaveLength(expected.total);
      expect(expected.sources).toEqual([...sources].sort());
      // The membership change refreshes the open list.
      await expect(noFavorites).toHaveCount(0, { timeout: 30_000 });
      await expect(people).toHaveAccessibleName('People: Favorites');
      await expect(scopeLine).toHaveCount(0);
      const label = page.getByTestId('page-label');
      const pages = Math.ceil(expected.total / 25);
      const seen: string[] = [];
      let contractRows = 0;
      for (let n = 1; n <= pages; n++) {
        if (n > 1) await page.getByTestId('page-next').click();
        await expect(label).toHaveAttribute('data-page', String(n));
        const want = expected.keys.slice((n - 1) * 25, n * 25);
        await expect.poll(shown).toEqual(want);
        contractRows += await list.getByTestId('inbox-row').filter({ hasText: 'Contract draft' }).count();
        seen.push(...want);
      }
      expect(new Set(seen).size, 'no conversation twice').toBe(seen.length);
      expect(seen, 'no conversation missing').toEqual(expected.keys);
      // "Contract draft" has 2 Favorites (Anna and Carol) and is listed once.
      expect(contractRows).toBe(1);
      // The popup counts the Favorites, read when the Filters row opens.
      await page.getByTestId('inbox-filters-toggle').click();
      await expect(page.getByTestId('inbox-filters-row')).toHaveCount(0);
      const popup = await openPeopleFilter(page);
      await expect(popup.getByTestId('inbox-people-option').filter({ hasText: 'Favorites' })).toHaveAccessibleName(
        'Favorites, 3',
      );
      await expect(popup.getByTestId('inbox-people-option').filter({ hasText: 'Favorites' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await page.keyboard.press('Escape');
    });
  } catch (error) {
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed())
        await info.attach('favorites-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('favorites-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

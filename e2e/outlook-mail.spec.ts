import { TeamsStore } from '../src/db/teams/store';
import type { Db } from '../src/db';
/**
 * Outlook Mail end to end (add-microsoft-outlook-mail 12.1) on the browser path with fixture pages
 * (add-browser-session-sources task 17.3): BRIEF_OUTLOOK_MAIL_FIXTURE=1 starts the test Chromium, the fixture sign-in
 * page and the fixture Outlook web app (src/connectors/outlook-mail/browser/__fixtures__/owaWeb.ts). Covers: Add
 * Microsoft account twice from Settings (personal with a 12-month window, then work), Inbox (the source and Account
 * menus, Unread, Starred, Drafts, Sent, Email only and Messaging only), the conversation reader and Mark all read,
 * Content's attachments (Reveal and a cloud link), Search under Mail, Cancel of a running import, a relaunch that
 * resumes only enabled accounts without any sign-in, and Disconnect with delete (work) then keep (personal).
 *
 * The specs play the user in the visible sign-in window and read the fixture Outlook web app through the dev-only
 * hook `globalThis.__briefBrowserFixture` (src/main/devFixtures.ts): its service calls per account, its count of
 * calls that changed state, its count of sign-in pages, and a hold of its service calls. The first test runs its walks
 * in main (BRIEF_BACKFILL_IN_PROCESS=1). The second test runs acquisition through the backfill utilityProcess, its
 * production topology. Each test owns a temporary profile on the stock Electron.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { OUTLOOK_READ_ACTIONS } from '../src/connectors/outlook-mail/browser/client';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { closeEmailFixture, drawHistoryMessage } from './helpers/emailComposeFixture';
import {
  OUTLOOK_PERSONAL,
  OUTLOOK_WORK,
  outlookKey,
  restoreMicrosoftSessions,
  signInMicrosoft,
} from './helpers/outlookBrowserFixture';
import {
  chooseInboxSource,
  openInboxSources,
  chooseInboxView,
  closeSenderCard,
  expectEmailText,
  openInboxFilter,
  openSenderCard,
  settledInboxFixtures,
  stableInboxRead,
} from './helpers/inbox';
import { chooseFromMore, openSettings } from './helpers/settings';

const PERSONAL = OUTLOOK_PERSONAL.email;
const WORK = OUTLOOK_WORK.email;
const PKEY = outlookKey(OUTLOOK_PERSONAL);
const WKEY = outlookKey(OUTLOOK_WORK);

/** The dev-only hook src/main/devFixtures.ts sets in main while a browser fixture runs. */
type Hooked = typeof globalThis & {
  __briefBrowserFixture: {
    signInPagesServed(provider: string): number;
    outlook: {
      actionsOf(email: string): string[];
      stateChanges(): number;
      hold(): void;
      release(): void;
    };
  };
};
/** The service calls of the account with `email` at the fixture Outlook web app. */
const actionsOf = (app: ElectronApplication, email: string): Promise<string[]> =>
  app.evaluate((_, e) => (globalThis as Hooked).__briefBrowserFixture.outlook.actionsOf(e), email);
/** How many calls changed state at the fixture Outlook web app. */
const stateChanges = (app: ElectronApplication): Promise<number> =>
  app.evaluate(() => (globalThis as Hooked).__briefBrowserFixture.outlook.stateChanges());
/** How many Microsoft sign-in pages the fixture served in this launch. */
const signInPages = (app: ElectronApplication): Promise<number> =>
  app.evaluate(() => (globalThis as Hooked).__briefBrowserFixture.signInPagesServed('microsoft'));
async function choose(page: Page, label: RegExp) {
  await chooseInboxSource(page, label);
}
const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

test('Outlook Mail: add two accounts, Inbox, reader, Mark all read, Content, Search, Cancel, relaunch and Disconnect', async ({}, info) => {
  test.setTimeout(300_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-e2e-')));
  let app: ElectronApplication | undefined;
  const logs: string[] = [];
  const launch = async (restore = false): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
        BRIEF_BACKFILL_IN_PROCESS: '1',
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    if (restore) await restoreMicrosoftSessions(app, [OUTLOOK_PERSONAL, OUTLOOK_WORK]);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const one = <T>(sql: string, ...args: unknown[]): T => all<T>(sql, ...args)[0]!;
  const n = (sql: string, ...args: unknown[]): number => one<{ n: number }>(sql, ...args).n;
  const record = (messageId: string): string =>
    one<{ id: string }>('SELECT record_id id FROM outlook_mail_messages WHERE message_id=?', messageId).id;
  const accountOf = (key: string): string =>
    one<{ id: string }>("SELECT id FROM source_accounts WHERE source='outlook-mail' AND account_key=?", key).id;
  const live = (accountId: string): number =>
    n("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", accountId);
  const lastSuccess = (accountId: string): number | null =>
    one<{ t: number | null }>('SELECT last_success_at t FROM outlook_mail_account_state WHERE account_id=?', accountId)
      .t;
  const states = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.listConnectorStatus())
        .find((s) => s.id === 'outlook-mail')
        ?.accounts?.map((a) => [a.key, a.state])
        .sort(),
    );
  /** Holds or releases the fixture Outlook web app's service calls. */
  const hold = (on: boolean) =>
    app!.evaluate((_, h) => {
      const outlook = (globalThis as Hooked).__briefBrowserFixture.outlook;
      if (h) outlook.hold();
      else outlook.release();
    }, on);
  /** Every service call of both accounts was a read, and nothing changed at Outlook. */
  const readOnly = async () => {
    for (const action of [...(await actionsOf(app!, PERSONAL)), ...(await actionsOf(app!, WORK))])
      expect(OUTLOOK_READ_ACTIONS).toContain(action);
    expect(await stateChanges(app!)).toBe(0);
  };
  const counts = (page: Page) => stableInboxRead(() => page.evaluate(() => window.brief.inboxFilterCounts()));
  const outlookUnread = async (page: Page): Promise<Record<string, number>> =>
    Object.fromEntries(
      (await counts(page)).filter((row) => row.source === 'outlook-mail').map((row) => [row.accountId, row.unread]),
    );
  const block = (page: Page, key: string) => page.getByTestId(`microsoft-account-${key}`);
  /**
   * The account is connected and its Outlook Mail row holds `held` (clarify-source-connection-settings D4, D5): the
   * account's status line says "Connected.", and the app row says only what Brief holds.
   */
  const connectedHolding = async (page: Page, key: string, held: string | RegExp, timeout = 5_000) => {
    await expect(page.getByTestId(`account-outlook-mail-${key}-status`)).toHaveText(held, { timeout });
    await expect(page.getByTestId(`microsoft-account-${key}-status`)).toHaveText('Connected', { timeout });
  };

  try {
    let page = await launch();

    // ── Add: the personal account with a 12-month window, then the work account ──
    await openSettings(page, 'microsoft');
    await page.getByTestId('outlook-backfill-days-365').click();
    await expect(page.getByTestId('outlook-backfill-days-365')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('add-microsoft').click();
    await signInMicrosoft(app!, dir, OUTLOOK_PERSONAL);
    await connectedHolding(page, PKEY, /^(?:Outlook Mail · )?6 messages(?: · checked .+)?$/, 60_000);
    await page.getByTestId('add-microsoft').click();
    await signInMicrosoft(app!, dir, OUTLOOK_WORK);
    await connectedHolding(page, WKEY, /^(?:Outlook Mail · )?1 messages?(?: · checked .+)?$/, 60_000);
    await expect(block(page, PKEY)).toContainText('Personal');
    await expect(block(page, WKEY)).toContainText('Work · contoso.example');
    await expect(page.getByTestId('account-teams-' + PKEY)).toBeVisible();
    await expect(page.getByTestId('connect-teams-' + PKEY)).toHaveCount(0);
    // The work account offers Teams. Its label reads "Import all chats and channels" once the Teams catalog of the
    // sign-in is read and nothing is selected yet (TeamsSourceRow), which can be before or after this check.
    await expect(page.getByTestId('connect-teams-' + WKEY)).toHaveText(/^(Connect|Import all chats and channels)$/);
    await expect(page.getByTestId('connect-teams-' + WKEY)).toBeEnabled();
    await expect(page.getByTestId('disconnect-teams-' + WKEY)).toHaveCount(0);
    await connectedHolding(page, PKEY, /^(?:Outlook Mail · )?6 messages(?: · checked .+)?$/);
    const personal = accountOf(PKEY),
      work = accountOf(WKEY);
    await settledInboxFixtures(page, ['outlook-mail']);
    // The 12-month window holds every held folder's mail but the 800-day-old Kickoff; Junk and Deleted Items stay out.
    expect([live(personal), live(work)]).toEqual([6, 1]);
    expect(
      n("SELECT count(*) n FROM outlook_mail_messages WHERE message_id IN ('fx-p-junk-1','fx-p-del-1','fx-p-old-1')"),
    ).toBe(0);

    const in1 = record('fx-p-in-1'),
      sent1 = record('fx-p-sent-1'),
      win1 = record('fx-w1-in-1');

    // ── Inbox: the source choice and its Account menu, the views, Email only and Messaging only ──
    await go(page, '/inbox/unread?mode=standard');
    // Unread is a filter of All: the title stays Inbox (move-unread-starred-to-filters).
    await expect(page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await expect(page.getByTestId('inbox-filter-unread')).toHaveAttribute('aria-pressed', 'true');
    await choose(page, /^Outlook Mail/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?source=outlook-mail&mode=standard$/);
    await (await openInboxSources(page)).getByRole('button', { name: /^Outlook Mail/ }).click();
    // The account menu takes its accessible name from its trigger, the Outlook Mail provider entry (Radix
    // aria-labelledby), so the name starts with the provider.
    const accountMenu = page.getByRole('menu', { name: /^Outlook Mail/ });
    await expect(accountMenu.getByRole('menuitemradio')).toHaveText([/^All accounts/, /fixture-/, /fixture-/]);
    await expect(accountMenu.getByRole('menuitemradio', { name: new RegExp(`^${PERSONAL}`) })).toHaveCount(1);
    await expect(accountMenu.getByRole('menuitemradio', { name: new RegExp(`^${WORK}`) })).toHaveCount(1);
    await page.keyboard.press('Escape');
    const unreadRows = page.getByTestId('inbox-list').getByTestId('inbox-row');
    await expect(unreadRows).toHaveCount(2);
    await expect(unreadRows.filter({ hasText: 'Launch plan' })).toHaveCount(1);
    await expect(unreadRows.filter({ hasText: 'Release checklist' })).toHaveCount(1);
    expect(await outlookUnread(page)).toEqual({ [personal]: 1, [work]: 1 });

    await go(page, '/inbox?source=outlook-mail&mode=standard');
    const namedEmail = page.getByTestId('inbox-row').filter({ hasText: 'Weekly build notes' });
    await expect(namedEmail.locator('.inbox-row__name')).toHaveText('Dev Team');
    const senderAvatar = namedEmail.locator('..').getByTestId('inbox-row-person');
    await expect(senderAvatar.locator('img')).toHaveCount(0);
    await senderAvatar.hover();
    await expect(page.getByTestId('inbox-person-card')).toContainText('Here as dev@example.com');
    await page.mouse.move(1800, 900);
    await go(page, '/inbox/unread?source=outlook-mail');

    // Starred is a filter of All; its address keeps the mode of All (move-unread-starred-to-filters).
    await openInboxFilter(page, 'Starred');
    await expect(page).toHaveURL(/#\/inbox\/starred\?source=outlook-mail&mode=prioritized$/);
    const starred = page.getByTestId('inbox-starred-list').getByTestId('inbox-row');
    await expect(starred).toHaveCount(1);
    await expect(starred).toContainText('Launch plan');
    // Where the star is set is in the sender card's header, not on the row (compact-inbox-density-and-controls D1).
    await expect(starred).not.toContainText('Flagged in Outlook');
    await expect((await openSenderCard(page, starred)).getByTestId('inbox-sender-card-head')).toContainText(
      'Flagged in Outlook',
    );
    await closeSenderCard(page);

    await chooseInboxView(page, 'Drafts & Sent');
    await expect(page).toHaveURL(/#\/inbox\/drafts\?source=outlook-mail$/);
    const outbox = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row');
    const draft = outbox.filter({ hasText: 'Agenda for the review' });
    await expect(draft).toHaveCount(1);
    // The draft's place is in the sender card's header, not on the row.
    await expect(draft).not.toContainText('Draft in Outlook');
    await expect((await openSenderCard(page, draft)).getByTestId('inbox-sender-card-head')).toContainText(
      'Draft in Outlook',
    );
    await closeSenderCard(page);
    const readBefore = n('SELECT count(*) n FROM record_read_state');
    await draft.click();
    // One sign-in gives reads and writes: the held provider draft opens in the shared editor with no consent.
    await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Edit draft', exact: true });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel('Subject', { exact: true })).toHaveValue('Agenda for the review');
    await expect(editor.getByRole('textbox', { name: 'editable markdown' })).toContainText(
      'Draft agenda: goals, risks, dates.',
    );
    await editor.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('.mail-composer')).toHaveCount(0);
    await expect(page).not.toHaveURL(/#\/inbox\/compose(?:\?|$)/);
    expect(n('SELECT count(*) n FROM record_read_state')).toBe(readBefore);
    await page.getByTestId('outbox-tab-sent').click();
    await expect(page).toHaveURL(/#\/inbox\/sent\?source=outlook-mail$/);
    await expect(outbox).toHaveCount(1);
    await expect(outbox).toContainText('Re: Launch plan');
    expect(n('SELECT count(*) n FROM record_read_state')).toBe(readBefore);

    await openInboxFilter(page, 'Unread');
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await choose(page, /^Email only/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?only=email&mode=standard$/);
    const outlookRows = unreadRows.filter({ has: page.locator('.inbox-row__mark[aria-label="Outlook Mail"]') });
    await expect(outlookRows).toHaveCount(2);
    await choose(page, /^Messaging only/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?only=messaging&mode=standard$/);
    await expect(outlookRows).toHaveCount(0);
    await expect(unreadRows).toHaveCount(0);

    // ── Reader: conv-plan opens on its Inbox message with the reply as collapsed context; only the target is marked ──
    await choose(page, /^Outlook Mail/);
    await expect(page).toHaveURL(/#\/inbox\/unread\?source=outlook-mail&mode=standard$/);
    await unreadRows.filter({ hasText: 'Launch plan' }).click();
    const history = page.getByTestId('inbox-email-history');
    await expect(history).toBeVisible();
    await expect(history.locator(`[data-inbox-email="${in1}"] .mail-reader__body`)).toBeVisible();
    await expect(history.locator(`[data-inbox-email="${in1}"] .inbox-email__header`)).toHaveCount(0);
    // The reply box shares the reader with the virtualized history, so the collapsed sent reply can lie outside its window.
    const sentEmail = history.locator(`[data-inbox-email="${sent1}"]`);
    await drawHistoryMessage(page, sentEmail);
    await expect(sentEmail.locator('.inbox-email-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect
      .poll(() => all<{ id: string }>('SELECT record_id id FROM record_read_state WHERE read=1').map((r) => r.id))
      .toEqual([in1]);
    expect(await outlookUnread(page)).toEqual({ [personal]: 0, [work]: 1 });

    // Mark all read under Outlook Mail empties Unread, and Brief never wrote to Outlook.
    await page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read', exact: true }).click();
    await expect(page.getByTestId('inbox-mark-all-read').getByRole('status')).toHaveText(
      /^Marked [\d,]+ read in Brief\.$/,
      { timeout: 60_000 },
    );
    await expect.poll(() => outlookUnread(page)).toEqual({ [personal]: 0, [work]: 0 });
    expect(all<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', win1)).toEqual([{ read: 1 }]);
    await expect(unreadRows).toHaveCount(0);
    expect((await actionsOf(app!, PERSONAL)).length).toBeGreaterThan(0);
    await readOnly();

    // ── Content: Reveal deck.pdf shows the file in the account's folder; the cloud link has no download ──
    await captureFinder(app!);
    await go(page, `/content/${encodeURIComponent(in1)}`);
    await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
    // A mail file is a chip; Reveal is in its menu (unify-inbox-reader-headers D4).
    const deck = page.locator('.mail-attachment-chips li').filter({ hasText: 'deck.pdf' });
    await deck.getByRole('button', { name: 'File actions' }).click();
    await page
      .getByRole('menuitem', {
        name: process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder',
        exact: true,
      })
      .click();
    await expect.poll(async () => (await finderPaths(app!)).length).toBe(1);
    const revealed = (await finderPaths(app!))[0]!;
    const stored = one<{ path: string }>(
      `SELECT d.relative_path path FROM outlook_mail_attachment_downloads d JOIN outlook_mail_attachments a ON a.id=d.attachment_id
       WHERE a.record_id=? AND a.attachment_key='fx-att-deck' AND d.state='downloaded'`,
      in1,
    ).path;
    expect(stored.split('/')[0]).toBe(personal);
    expect(existsSync(revealed)).toBe(true);
    expect(realpathSync(revealed)).toBe(realpathSync(join(dir, 'source-files', 'outlook-mail', stored)));
    const links = page.getByRole('region', { name: 'Links' });
    const cloud = links.locator('li').filter({ hasText: 'Launch plan.docx' });
    await expect(cloud.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
    await expect(links.getByRole('button')).toHaveText(['Open']);
    expect(
      n(
        `SELECT count(*) n FROM outlook_mail_attachment_downloads d JOIN outlook_mail_attachments a ON a.id=d.attachment_id
         WHERE a.kind='reference' AND d.state='downloaded'`,
      ),
    ).toBe(0);

    // ── Search: "Plan" finds the Outlook message under Mail, with its source and account on line 2 ──
    await expect
      .poll(
        async () => {
          const result = await page.evaluate(() => window.brief.searchCounts('Plan'));
          return result.counts.mail > 0 && !result.indexing;
        },
        { timeout: 90_000 },
      )
      .toBe(true);
    await go(page, '/search?q=Plan&in=mail');
    await expect(page.getByTestId('search-tab-mail')).toHaveAttribute('aria-selected', 'true');
    const hit = page
      .locator('.search-panel--full .search-row[data-source="outlook-mail"]')
      .filter({ hasText: 'Launch plan' })
      .first();
    await expect(hit).toBeVisible({ timeout: 30_000 });
    // Line 2 is "Outlook Mail › <account>" (its parts are separate elements, so the text has no spaces between them).
    await expect(hit).toContainText(/Outlook Mail\s*›\s*fixture-user@outlook\.com/);

    // ── Cancel: a running import pauses its account, which keeps its sign-in and its mail ──
    // (Search's keyword-only note has its own Settings link; leave the page so the sidebar's is the one.)
    await go(page, '/');
    await openSettings(page, 'microsoft');
    await hold(true);
    await chooseFromMore(page, `more-outlook-mail-${PKEY}`, `reimport-outlook-mail-${PKEY}`);
    await page.getByTestId(`cancel-outlook-mail-${PKEY}`).click();
    await hold(false);
    await expect(page.getByTestId('microsoft-account-' + PKEY + '-status')).toContainText('Paused', {
      timeout: 30_000,
    });
    await expect
      .poll(() => states(page))
      .toEqual(
        [
          [PKEY, 'paused'],
          [WKEY, 'connected'],
        ].sort(),
      );
    expect(
      one<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', personal).enabled,
    ).toBe(0);
    expect(live(personal)).toBe(6);
    // Paused is not disconnected: its message is not marked as retained from a disconnected account.
    await go(page, `/content/${encodeURIComponent(in1)}`);
    await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
    await expect(page.locator('.mail-attachment-chips li').filter({ hasText: 'deck.pdf' })).toBeVisible();
    await expect(page.getByTestId('outlook-retained')).toHaveCount(0);

    // ── Relaunch: only the enabled (work) account resumes, with no sign-in window ──
    const workBefore = lastSuccess(work)!,
      personalBefore = lastSuccess(personal);
    await app!.close();
    page = await launch(true);
    await expect.poll(() => lastSuccess(work), { timeout: 60_000 }).toBeGreaterThan(workBefore);
    await expect
      .poll(() => states(page), { timeout: 30_000 })
      .toEqual(
        [
          [PKEY, 'paused'],
          [WKEY, 'connected'],
        ].sort(),
      );
    expect(await signInPages(app!)).toBe(0);
    expect((await actionsOf(app!, WORK)).length).toBeGreaterThan(0);
    await readOnly();

    // ── Disconnect: the work account with delete removes only its mail ──
    await openSettings(page, 'microsoft');
    // As late as possible before the paused account is turned back on: since the relaunch no service call was made for
    // it and its import never ran, so a late wrongful run is caught too, not only one that came first.
    expect(await actionsOf(app!, PERSONAL)).toEqual([]);
    expect(lastSuccess(personal)).toBe(personalBefore);
    await page.getByTestId(`connect-outlook-mail-${PKEY}`).click();
    await connectedHolding(page, PKEY, /^(?:Outlook Mail · )?6 messages(?: · checked .+)?$/, 60_000);
    expect(await signInPages(app!)).toBe(0);
    await page.getByTestId(`microsoft-account-${WKEY}-menu`).click();
    await page.getByTestId(`disconnect-microsoft-${WKEY}`).click();
    const dialog = page.getByTestId('disconnect-dialog-outlook-mail');
    await expect(dialog).toContainText(WORK);
    await dialog.getByTestId('delete-imported-data').check();
    await dialog.getByTestId('confirm-disconnect').click();
    await expect(block(page, WKEY)).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(() => live(work), { timeout: 30_000 }).toBe(0);
    expect(live(personal)).toBe(6);
    expect(
      one<{ enabled: number }>('SELECT enabled FROM source_connections WHERE account_id=?', personal).enabled,
    ).toBe(1);

    // ── Then the personal account with keep: its mail stays, browsable as retained ──
    await page.getByTestId(`microsoft-account-${PKEY}-menu`).click();
    await page.getByTestId(`disconnect-microsoft-${PKEY}`).click();
    await expect(dialog).toContainText(PERSONAL);
    await expect(dialog.getByTestId('delete-imported-data')).not.toBeChecked();
    await dialog.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId(`microsoft-account-${PKEY}-status`)).toContainText('Disconnected', {
      timeout: 30_000,
    });
    expect(live(personal)).toBe(6);
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const s = (await window.brief.inspectionSummaries()).find((x) => x.accountId === id);
          return s ? [s.count, s.enabled] : null;
        }, personal),
      )
      .toEqual([6, false]);
    await go(page, `/content/${encodeURIComponent(in1)}`);
    await expect(page.getByRole('heading', { name: 'Launch plan', exact: true })).toBeVisible();
    // Marked as retained from a disconnected account, its copied attachments still there, and nothing that imports.
    await expect(page.getByTestId('outlook-retained')).toHaveText(
      'Retained from a disconnected account. Brief imports nothing more for it.',
    );
    await expect(
      page
        .locator('.mail-attachment-chips li')
        .filter({ hasText: 'deck.pdf' })
        .getByRole('button', { name: 'File actions' }),
    ).toBeVisible();
    // No import action, by the one rule MailDetail.test.ts applies: no enabled button reading retry, reimport, import or
    // (re)connect, in any case.
    await expect(
      page.locator('button:not([disabled])').filter({ hasText: /retry|reimport|import|connect/i }),
    ).toHaveCount(0);
  } catch (error) {
    // Diagnostics only: a failure here never replaces the test's own error.
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed()) {
        await info.attach('outlook-mail-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
        await page.screenshot({ animations: 'disabled', path: info.outputPath('outlook-mail-failure.png') });
      }
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('outlook-mail-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    if (app) {
      const page = app.windows()[0];
      if (page) await closeEmailFixture({ app, page });
      else await app.close();
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Outlook Mail through the backfill worker: add, read in Inbox, relaunch without a sign-in', async ({}, info) => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-worker-e2e-')));
  let app: ElectronApplication | undefined;
  const logs: string[] = [];
  // No BRIEF_BACKFILL_IN_PROCESS: every walk runs in the backfill utilityProcess over its own fixture install.
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_OUTLOOK_MAIL_FIXTURE: '1' },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });
    return page;
  };
  const lastSuccess = (): number | null => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return (
        db
          .prepare(
            `SELECT s.last_success_at t FROM outlook_mail_account_state s JOIN source_accounts a ON a.id=s.account_id
             WHERE a.account_key=?`,
          )
          .get(PKEY) as { t: number | null }
      ).t;
    } finally {
      db.close();
    }
  };
  const summary = (page: Page) =>
    page.evaluate(async () => {
      const s = (await window.brief.inspectionSummaries()).find((x) => x.source === 'outlook-mail');
      return s ? [s.count, s.enabled] : null;
    });
  /** The account is connected and its Outlook Mail row holds 6 messages (clarify-source-connection-settings D4, D5). */
  const connectedSix = async (page: Page, timeout: number) => {
    await expect(page.getByTestId(`account-outlook-mail-${PKEY}-status`)).toHaveText(
      /^(?:Outlook Mail · )?6 messages(?: · checked .+)?$/,
      { timeout },
    );
    await expect(page.getByTestId(`microsoft-account-${PKEY}-status`)).toHaveText('Connected');
  };
  try {
    let page = await launch();

    // ── Add the personal account; its import runs in the worker, which attaches to Brief's one Chrome ──
    await openSettings(page, 'microsoft');
    await page.getByTestId('add-microsoft').click();
    // The visible takeover can appear before the provider fixture receives its first request.
    await expect
      .poll(
        () => app!.evaluate(() => (globalThis as Hooked).__briefBrowserFixture?.signInPagesServed('microsoft') ?? 0),
        { timeout: 30000 },
      )
      .toBeGreaterThan(0);
    await signInMicrosoft(app!, dir, OUTLOOK_PERSONAL);
    await connectedSix(page, 60_000);
    expect(await signInPages(app!)).toBeGreaterThan(0);
    expect(await summary(page)).toEqual([6, true]);
    for (const action of await actionsOf(app!, PERSONAL)) expect(OUTLOOK_READ_ACTIONS).toContain(action);

    // ── Inbox: one Outlook row opens with its body ──
    await go(page, '/inbox?mode=standard');
    const launchPlan = page.getByTestId('inbox-list').getByTestId('inbox-row').filter({ hasText: 'Launch plan' });
    await launchPlan.click();
    await expectEmailText(page.getByTestId('inbox-email-history'), 'Here is the deck for Thursday', {
      timeout: 30_000,
    });

    // ── Relaunch: the account resumes through the worker with no sign-in, and its counts are unchanged ──
    const before = lastSuccess()!;
    await app!.close();
    // Only this closed fixture profile contains a simulated legacy import.
    const damaged = new Database(join(dir, 'brief.db'), { fileMustExist: true });
    const target = damaged
      .prepare("SELECT record_id FROM outlook_mail_messages WHERE body LIKE '%Here is the deck for Thursday%'")
      .pluck()
      .get() as string;
    try {
      expect(target).toBeTruthy();
      damaged
        .prepare(
          "UPDATE outlook_mail_messages SET body='',body_status='source-empty',normalized_body='',normalized_status='source-empty' WHERE record_id=?",
        )
        .run(target);
      damaged.prepare("UPDATE source_records SET input_hash='legacy',payload_hash='legacy' WHERE id=?").run(target);
    } finally {
      damaged.close();
    }
    page = await launch();
    await restoreMicrosoftSessions(app!, [OUTLOOK_PERSONAL]);
    await expect.poll(() => lastSuccess(), { timeout: 60_000 }).toBeGreaterThan(before);
    const fixed = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      expect(
        fixed.prepare('SELECT normalized_body FROM outlook_mail_messages WHERE record_id=?').pluck().get(target),
      ).toContain('Here is the deck for Thursday');
    } finally {
      fixed.close();
    }
    for (const action of await actionsOf(app!, PERSONAL)) expect(OUTLOOK_READ_ACTIONS).toContain(action);
    expect(await signInPages(app!)).toBe(0);
    await openSettings(page, 'microsoft');
    await connectedSix(page, 30_000);
    expect(await summary(page)).toEqual([6, true]);
  } catch (error) {
    // Diagnostics only: a failure here never replaces the test's own error.
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed()) {
        await info.attach('outlook-worker-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
        await page.screenshot({ animations: 'disabled', path: info.outputPath('outlook-worker-failure.png') });
      }
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('outlook-worker-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Teams history shares the Outlook work session and keeps a separate checkpoint', async () => {
  test.setTimeout(150_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-teams-e2e-')));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', '--user-data-dir=' + dir],
      env: { ...process.env, BRIEF_OUTLOOK_MAIL_FIXTURE: '1', BRIEF_TEAMS_FIXTURE: dir },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 920 });
    await openSettings(page, 'microsoft');
    await page.getByTestId('add-microsoft').click();
    await signInMicrosoft(app, dir, OUTLOOK_WORK);
    await expect(page.getByTestId('microsoft-account-' + WKEY + '-status')).toHaveText('Connected', { timeout: 60000 });
    const db = new Database(join(dir, 'brief.db'), { fileMustExist: true });
    try {
      const mail = () => db.prepare('SELECT last_success_at FROM outlook_mail_account_state').pluck().get();
      // Connection can finish before the first mail import commits its checkpoint.
      await expect.poll(mail, { timeout: 60_000 }).toBeTruthy();
      const checkpoint = mail();
      new TeamsStore(db as Db, WKEY).commit({
        accountKey: WKEY,
        stream: 'catalog',
        previous: null,
        next: '1',
        conversations: [
          { id: 'dm', name: 'Mina', kind: 'direct' },
          { id: 'design', name: 'Launch', kind: 'channel', teamId: 'work' },
        ],
        messages: [
          {
            id: 'note',
            parent: null,
            conversation: 'dm',
            author: 'mina',
            revision: 1,
            sentAt: Math.floor(Date.now() / 86400000) * 86400000,
            body: 'Fixture agenda',
            deleted: false,
            mentions: [],
            files: [],
            reactions: [],
          },
        ],
      });
      const connect = page.getByTestId('connect-teams-' + WKEY);
      await expect(connect).toBeDisabled();
      await page.getByTestId('teams-choose-' + WKEY).click();
      for (const label of [/Mina/, /Launch/]) {
        const box = page.getByRole('checkbox', { name: label });
        await box.click();
        await expect(box).toBeChecked();
        await expect(box).toBeEnabled();
      }
      await page.keyboard.press('Escape');
      await expect(connect).toBeEnabled();
      await connect.click();
      await expect(page.getByTestId('account-teams-' + WKEY + '-status')).toHaveText('Connected', { timeout: 30000 });
      expect(db.prepare('SELECT count(*) FROM teams_messages').pluck().get()).toBe(3);
      expect(
        db
          .prepare("SELECT json_extract(payload,'$.message.body') FROM teams_messages WHERE message='note'")
          .pluck()
          .get(),
      ).toBe('Fixture agenda 😀');
      await page.getByTestId('disconnect-teams-' + WKEY).click();
      await expect(page.getByTestId('keep-teams-' + WKEY)).toBeChecked();
      await page.getByTestId('confirm-disconnect-teams-' + WKEY).click();
      await expect(page.getByTestId('account-teams-' + WKEY + '-status')).toContainText('Disconnected');
      expect(db.prepare('SELECT count(*) FROM teams_messages').pluck().get()).toBe(3);
      expect(mail()).toEqual(checkpoint);
      await expect(page.getByTestId('microsoft-account-' + WKEY + '-status')).toHaveText('Connected', {
        timeout: 60000,
      });
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

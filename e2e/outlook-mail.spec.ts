/**
 * Outlook Mail end to end (add-microsoft-outlook-mail 12.1) over the Outlook dev fixture (BRIEF_OUTLOOK_MAIL_FIXTURE=1):
 * the fake Microsoft sign-in (src/main/microsoft/testing/fixtureAuth.ts) and the one Graph corpus
 * (src/connectors/outlook-mail/test-fixtures.ts). Covers: Add Microsoft account twice from Settings (personal with a
 * 12-month window, then work), Inbox (the source and Account menus, Unread, Starred, Drafts, Sent, Email only and
 * Messaging only), the conversation reader and Mark all read, Content's attachments (Reveal and a cloud link), Search
 * under Mail, Cancel of a running import, a relaunch that resumes only enabled accounts without any sign-in, and
 * Disconnect with delete (work) then keep (personal).
 *
 * The first test reads the fixture's Graph call ledger, so its walks run in main (BRIEF_BACKFILL_IN_PROCESS=1) and
 * share main's fixture; it reads that ledger (whole, and per mailbox), the fake sign-in's interactive count, and holds
 * Graph replies through the dev-only hook `globalThis.__briefOutlookFixture` (src/main/devFixtures.ts). The second
 * test runs acquisition through the backfill utilityProcess, its production topology, and asserts through the UI and
 * main's sign-in count only (the worker's ledger is its own). Each test owns a temporary profile on the stock Electron.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { closeEmailFixture, drawHistoryMessage } from './helpers/emailComposeFixture';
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

const PERSONAL = 'fixture-user@outlook.com';
const WORK = 'fixture-work@contoso.example';
const PKEY = `9188040d-6c67-4c5b-b112-36a304b66dad:${PERSONAL}`;
const WKEY = `11111111-1111-1111-1111-111111111111:${WORK}`;

/** The dev-only hook src/main/devFixtures.ts sets in main while the Outlook fixture is on (OutlookFixtureHook). */
type Hooked = typeof globalThis & {
  __briefOutlookFixture: {
    calls(): string[];
    callsFor(address: string): string[];
    interactiveSignIns(): number;
    hold(): void;
    release(): void;
  };
};
type HookCall = Exclude<keyof Hooked['__briefOutlookFixture'], 'callsFor'>;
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
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
        BRIEF_BACKFILL_IN_PROCESS: '1',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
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
  /** One call on main's Outlook fixture hook. */
  const hook = <K extends HookCall>(name: K) =>
    app!.evaluate(
      (_, k) => (globalThis as Hooked).__briefOutlookFixture[k]() as ReturnType<Hooked['__briefOutlookFixture'][K]>,
      name,
    );
  const calls = () => hook('calls');
  /** The ledger calls made with one mailbox's token (the hook keys them by a hash of the address). */
  const callsFor = (address: string) =>
    app!.evaluate((_, a) => (globalThis as Hooked).__briefOutlookFixture.callsFor(a), address);
  const counts = (page: Page) => stableInboxRead(() => page.evaluate(() => window.brief.inboxFilterCounts()));
  const outlookUnread = async (page: Page): Promise<Record<string, number>> =>
    Object.fromEntries(
      (await counts(page)).filter((row) => row.source === 'outlook-mail').map((row) => [row.accountId, row.unread]),
    );
  const block = (page: Page, key: string) => page.getByTestId(`microsoft-account-${key}`);
  const row = (page: Page, key: string) => page.getByTestId(`account-outlook-mail-${key}`);

  try {
    let page = await launch();

    // ── Add: the personal account with a 12-month window, then the work account ──
    await openSettings(page, 'microsoft');
    await page.getByTestId('outlook-backfill-days').selectOption('365');
    await expect(page.getByTestId('outlook-backfill-days')).toHaveValue('365');
    await page.getByTestId('add-microsoft').click();
    await expect(row(page, PKEY)).toContainText('Connected · 6 messages', { timeout: 60_000 });
    await page.getByTestId('add-microsoft').click();
    await expect(row(page, WKEY)).toContainText(/Connected · 1 messages?/, { timeout: 60_000 });
    await expect(block(page, PKEY)).toContainText('Personal');
    await expect(block(page, WKEY)).toContainText('Work · contoso.example');
    await expect(row(page, PKEY)).toContainText('Connected · 6 messages');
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
      win1 = record('fx-w-in-1');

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
    // A held provider draft needs explicit write consent before its shared editor opens.
    await page.getByRole('button', { name: 'Edit draft', exact: true }).click();
    const grant = page.getByRole('dialog', { name: 'Enable sending' });
    await expect(grant).toBeVisible();
    await grant.getByRole('button', { name: 'Enable sending' }).click();
    await expect(grant).toHaveCount(0);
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

    // Mark all read under Outlook Mail empties Unread, and Brief never wrote to Graph.
    await page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read', exact: true }).click();
    await expect(page.getByTestId('inbox-mark-all-read').getByRole('status')).toHaveText(
      /^Marked [\d,]+ read in Brief\.$/,
      { timeout: 60_000 },
    );
    await expect.poll(() => outlookUnread(page)).toEqual({ [personal]: 0, [work]: 0 });
    expect(all<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', win1)).toEqual([{ read: 1 }]);
    await expect(unreadRows).toHaveCount(0);
    const ledger = await calls();
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.filter((call) => !call.startsWith('GET '))).toEqual([]);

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
    await hook('hold');
    await chooseFromMore(page, `more-outlook-mail-${PKEY}`, `reimport-outlook-mail-${PKEY}`);
    await page.getByTestId(`cancel-outlook-mail-${PKEY}`).click();
    await hook('release');
    await expect(row(page, PKEY)).toContainText('Paused', { timeout: 30_000 });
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

    // ── Relaunch: only the enabled (work) account resumes, with no sign-in window or consent prompt ──
    const workBefore = lastSuccess(work)!,
      personalBefore = lastSuccess(personal);
    await app!.close();
    page = await launch();
    await expect.poll(() => lastSuccess(work), { timeout: 60_000 }).toBeGreaterThan(workBefore);
    await expect
      .poll(() => states(page), { timeout: 30_000 })
      .toEqual(
        [
          [PKEY, 'paused'],
          [WKEY, 'connected'],
        ].sort(),
      );
    expect(await hook('interactiveSignIns')).toBe(0);
    const resumed = await calls();
    expect(resumed.length).toBeGreaterThan(0);
    expect(resumed.filter((call) => !call.startsWith('GET '))).toEqual([]);
    expect((await callsFor(WORK)).length).toBeGreaterThan(0);

    // ── Disconnect: the work account with delete removes only its mail ──
    await openSettings(page, 'microsoft');
    // As late as possible before the paused account is turned back on: since the relaunch no Graph call carried its
    // token and its import never ran, so a late wrongful run is caught too, not only one that came first.
    expect(await callsFor(PERSONAL)).toEqual([]);
    expect(lastSuccess(personal)).toBe(personalBefore);
    await page.getByTestId(`connect-outlook-mail-${PKEY}`).click();
    await expect(row(page, PKEY)).toContainText('Connected · 6 messages', { timeout: 60_000 });
    expect(await hook('interactiveSignIns')).toBe(0);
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
    await page.getByTestId(`disconnect-microsoft-${PKEY}`).click();
    await expect(dialog).toContainText(PERSONAL);
    await expect(dialog.getByTestId('delete-imported-data')).not.toBeChecked();
    await dialog.getByTestId('confirm-disconnect').click();
    await expect(row(page, PKEY)).toContainText('Disconnected; imported data kept', { timeout: 30_000 });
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
      env: { ...process.env, BRIEF_OUTLOOK_MAIL_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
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
  const signIns = () => app!.evaluate(() => (globalThis as Hooked).__briefOutlookFixture.interactiveSignIns());
  const row = (page: Page) => page.getByTestId(`account-outlook-mail-${PKEY}`);
  try {
    let page = await launch();

    // ── Add the personal account; its import runs in the worker ──
    await openSettings(page, 'microsoft');
    await page.getByTestId('add-microsoft').click();
    await expect(row(page)).toContainText('Connected · 6 messages', { timeout: 60_000 });
    expect(await signIns()).toBe(1);
    expect(await summary(page)).toEqual([6, true]);
    // The walk did not run in main: main's own fixture saw only the sign-in's profile read.
    const mainCalls = await app!.evaluate(() => (globalThis as Hooked).__briefOutlookFixture.calls());
    expect(mainCalls.length).toBeGreaterThan(0);
    expect(mainCalls.filter((call) => call !== 'GET /v1.0/me')).toEqual([]);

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
    page = await launch();
    await expect.poll(() => lastSuccess(), { timeout: 60_000 }).toBeGreaterThan(before);
    expect(await signIns()).toBe(0);
    await openSettings(page, 'microsoft');
    await expect(row(page)).toContainText('Connected · 6 messages', { timeout: 30_000 });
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

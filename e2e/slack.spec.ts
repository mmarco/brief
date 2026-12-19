/**
 * Slack end to end on the browser path with fixture pages (add-slack-source task 11.1, moved to the browser session by
 * add-browser-session-sources task 17.5): the test Chromium, the fixture sign-in page and the fixture Slack web client
 * (e2e/helpers/slackBrowserFixture.ts). Covers: sign in, the picker before any history, the first import with its file,
 * Inbox, a Content detail with its thread, Search, the Slack profile as a Contact, Free up space, a new message on the
 * next check, a session that Slack ends, Sign in again as another user and as the same user, a second workspace deleted
 * on its own, keep Disconnect, a relaunch and deleting the kept data. Reactions: add, a custom emoji and remove.
 *
 * Owned temporary profile on the stock Electron. Free up space needs a copy of a message older than 3 months that nobody
 * opened for 30 days, 100 MB or more in all. The fixture file and its message are new and small: the test sets the
 * message's time to 100 days ago, the copy's viewed and requested dates to 31 days ago and its recorded size to 150 MB
 * in the owned profile before it checks Free up space.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { openInboxSources } from './helpers/inbox';
import { createTestProfile } from './helpers/profileOwnership';
import {
  SLACK_ACME,
  SLACK_OTHER,
  chooseSlackConversations,
  connectSlackFixture,
  slackFixture,
  launchSlackFixture,
  signInSlackFixture,
  slackAccountId,
  slackKeyOf,
} from './helpers/slackBrowserFixture';

const KEY = slackKeyOf(SLACK_ACME);
const CHECK_MS = 120_000;
/** #general (4 messages) and the DM with Ana (2 messages). #random is not chosen. */
const FIRST_IMPORT = 6;

test('Slack: sign in, picker, import, Inbox, Content, Search, Contacts, Free up space, Sign in again and Disconnect', async ({}, testInfo) => {
  test.setTimeout(480_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  const launch = async (): Promise<Page> => {
    await app?.close();
    const launched = await launchSlackFixture(dir, output);
    app = launched.app;
    return launched.page;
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
  const rec = (body: string): string =>
    one<{ id: string }>('SELECT record_id id FROM slack_messages WHERE body LIKE ?', `%${body}%`).id;
  const stateOf = async (page: Page, key: string) =>
    (await page.evaluate(() => window.brief.listConnectorStatus()))
      .find((s) => s.id === 'slack')
      ?.accounts?.find((a) => a.key === key)?.state;
  const summary = (page: Page, accountId: string) =>
    page.evaluate(
      async (id) => (await window.brief.inspectionSummaries()).find((s) => s.source === 'slack' && s.accountId === id),
      accountId,
    );
  const inInbox = (page: Page, id: string) =>
    page.evaluate(async (r) => (await window.brief.inspectInboxContent(r)).state, id);
  const row = (page: Page, key = KEY) => page.getByTestId(`account-slack-${key}`);
  const messagesOf = (accountId: string) => n('SELECT count(*) n FROM slack_messages WHERE account_id=?', accountId);
  try {
    let page = await launch();

    // ── Sign in: the visible window, then the picker before any history ──
    await connectSlackFixture(app!, page, dir, SLACK_ACME);
    expect(n('SELECT count(*) n FROM slack_messages')).toBe(0);
    const account = slackAccountId(dir, SLACK_ACME);
    // The sign-in read the catalog only.
    expect(await slackFixture(app!).methodsOf('T0001')).not.toContain('conversations.history');
    await openSettings(page, 'slack');
    await page.getByTestId(`conversations-slack-${KEY}`).click();
    const picker = page.getByTestId('slack-picker');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    // #general is starred in Slack: suggested. #random is not.
    await expect(picker.getByTestId('slack-picker-C1001')).toBeChecked({ timeout: 30_000 });
    await expect(picker.getByTestId('slack-picker-C1002')).not.toBeChecked();
    await expect(picker.getByTestId('slack-picker-D1001')).toHaveCount(0);
    expect(n('SELECT count(*) n FROM slack_messages')).toBe(0);
    await picker.getByTestId('slack-picker-save').click();
    await expect(picker).toHaveCount(0);

    // ── First import: the DMs and the chosen channel, never #random; the file downloads ──
    await expect.poll(async () => (await summary(page, account))?.count, { timeout: CHECK_MS }).toBe(FIRST_IMPORT);
    expect(n("SELECT count(*) n FROM slack_messages WHERE conversation_id='C1002'")).toBe(0);
    const welcome = rec('Welcome to Acme');
    const fileState = () =>
      one<{ s: string }>(
        'SELECT d.state s FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.record_id=?',
        welcome,
      ).s;
    await expect.poll(fileState, { timeout: CHECK_MS }).toBe('downloaded');
    await expect(row(page)).toContainText(`${FIRST_IMPORT} messages`, { timeout: 30_000 });

    // ── Inbox: Ana's DM is in; the user's own messages are not ──
    await expect.poll(() => inInbox(page, rec('Lunch?')), { timeout: 30_000 }).toBe('available');
    for (const body of ['Thanks', 'Looks good']) expect(await inInbox(page, rec(body)), body).toBe('outside');
    // All sources merges Slack in.
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.listInboxFeed({ limit: 50 }))).rows.map((r) => r.id), {
        timeout: 30_000,
      })
      .toContain(rec('Lunch?'));

    // ── Content: a thread parent with its reply and the conversation ──
    const parent = rec('Release plan');
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, parent);
    const thread = page.getByTestId('slack-thread');
    await expect(thread).toBeVisible({ timeout: 30_000 });
    await expect(thread.locator('li')).toHaveCount(2);
    await expect(thread).toContainText('Looks good');
    await expect(page.getByTestId('slack-conversation')).toContainText('#general');
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, welcome);
    await expect(
      page
        .getByTestId('slack-files')
        .getByRole('button', { name: process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder' }),
    ).toBeVisible({ timeout: 30_000 });

    // ── Search: Slack messages under the Messages tab ──
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.searchCounts('Release'))).counts.messages, {
        timeout: 60_000,
      })
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/search?q=Release&in=messages';
    });
    await expect(page.getByTestId('search-tab-messages')).toHaveAttribute('aria-selected', 'true');
    const hit = page.locator(`.search-panel--full .search-row[data-source="slack"]`).first();
    await expect(hit).toBeVisible({ timeout: 30_000 });
    await expect(hit).toContainText('Release');

    // ── Contacts: Ana's Slack profile is a Contact; the user's own profile is not ──
    await expect
      .poll(() => n("SELECT count(*) n FROM contact_identities WHERE identity_value='slack:t0001:u0002'"), {
        timeout: 90_000,
      })
      .toBe(1);
    const ana = one<{ id: string }>(
      "SELECT contact_id id FROM contact_identities WHERE identity_value='slack:t0001:u0002'",
    ).id;
    await expect
      .poll(async () => (await page.evaluate((id) => window.brief.getContact(id), ana))?.displayName, {
        timeout: 30_000,
      })
      .toBe('Ana Costa');
    expect(n("SELECT count(*) n FROM contact_identities WHERE identity_value='slack:t0001:u0001'")).toBe(0);

    // ── Free up space: an old copy not opened for 30 days goes; its message stays ──
    {
      const db = new Database(join(dir, 'brief.db'));
      try {
        db.pragma('busy_timeout = 5000');
        const monthAgo = Date.now() - 31 * 86_400_000;
        db.prepare(
          'UPDATE slack_attachment_downloads SET requested_at=?, last_viewed_at=?, byte_count=? WHERE attachment_id=(SELECT id FROM slack_attachments WHERE record_id=?)',
        ).run(monthAgo, monthAgo, 150 * 1024 * 1024, welcome);
        // The fixture message is days old: its time moves past the 3 months, in the owned profile only.
        db.prepare('UPDATE slack_messages SET timestamp=? WHERE record_id=?').run(
          Date.now() - 100 * 86_400_000,
          welcome,
        );
      } finally {
        db.close();
      }
    }
    const filePath = one<{ p: string }>(
      'SELECT d.relative_path p FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.record_id=?',
      welcome,
    ).p;
    await openSettings(page, 'slack');
    await expect(page.getByTestId(`slack-reclaim-${KEY}`)).toContainText('1 downloaded file · 150 MB recoverable', {
      timeout: 30_000,
    });
    await page.getByTestId(`free-space-slack-${KEY}`).click();
    await expect(page.getByTestId('slack-free-space-question')).toContainText(
      'Delete the copies of 1 file (150 MB) from Acme?',
    );
    await page.getByTestId('slack-free-space-confirm').click();
    await expect(page.getByTestId('slack-notice')).toContainText('Deleted 1 file copy from Acme');
    expect(fileState()).toBe('on-demand');
    await expect.poll(() => n('SELECT count(*) n FROM slack_file_cleanup'), { timeout: 30_000 }).toBe(0);
    expect(existsSync(join(dir, 'source-files', 'slack', filePath))).toBe(false);
    expect(n('SELECT count(*) n FROM slack_messages WHERE record_id=?', welcome)).toBe(1);

    // ── The next check brings a new message, once ──
    const late = `${Math.floor(Date.now() / 1000)}.000300`;
    await slackFixture(app!).add('T0001', 'D1001', {
      ts: late,
      user: 'U0002',
      text: '',
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Can you send the deck?' } }],
    });
    await expect
      .poll(() => n("SELECT count(*) n FROM slack_messages WHERE body LIKE '%send the deck%'"), { timeout: CHECK_MS })
      .toBe(1);
    expect(messagesOf(account)).toBe(FIRST_IMPORT + 1);
    expect(
      n(
        'SELECT count(*) n FROM (SELECT account_id,conversation_id,ts FROM slack_messages GROUP BY 1,2,3 HAVING count(*)>1)',
      ),
    ).toBe(0);

    // ── Slack ends the session: Sign-in needed, records kept ──
    // The browser session owns the sign-out, as for the other browser sources (connect sources through Chrome).
    await slackFixture(app!).signOut('T0001');
    await expect.poll(() => stateOf(page, KEY), { timeout: CHECK_MS }).toBe('sign-in-needed');
    await openSettings(page, 'slack');
    await expect(row(page)).toContainText('Sign-in needed');
    await expect(page.getByTestId(`sign-in-slack-${KEY}`)).toBeVisible();
    expect(messagesOf(account)).toBe(FIRST_IMPORT + 1);

    // ── Sign in again as someone else: refused, nothing saved ──
    await signInSlackFixture(app!, dir, { team: 'T0001', user: 'U0005', name: 'Acme' }, () =>
      page.evaluate((accountKey) => window.brief.connectConnector('slack', { accountKey }), KEY),
    );
    expect(await stateOf(page, KEY)).toBe('sign-in-needed');
    expect(n("SELECT count(*) n FROM source_accounts WHERE source='slack'")).toBe(1);

    // ── Sign in again: the same workspace resumes, no duplicates ──
    await connectSlackFixture(app!, page, dir, SLACK_ACME, { accountKey: KEY });
    await expect.poll(() => stateOf(page, KEY), { timeout: CHECK_MS }).toBe('connected');
    expect(n("SELECT count(*) n FROM source_accounts WHERE source='slack'")).toBe(1);
    expect(
      n(
        'SELECT count(*) n FROM (SELECT account_id,conversation_id,ts FROM slack_messages GROUP BY 1,2,3 HAVING count(*)>1)',
      ),
    ).toBe(0);

    // ── A second workspace side by side, then deleted on its own ──
    await connectSlackFixture(app!, page, dir, SLACK_OTHER);
    const second = slackAccountId(dir, SLACK_OTHER);
    await chooseSlackConversations(page, second, ['C2001']);
    await expect.poll(() => messagesOf(second), { timeout: CHECK_MS }).toBe(1);
    // Inbox scopes one Slack workspace at a time: All accounts, then each workspace.
    await page.evaluate(() => {
      location.hash = '/inbox?source=slack&mode=standard';
    });
    await (await openInboxSources(page)).getByRole('button', { name: /^Slack/ }).click();
    await expect(
      page
        .locator('.inbox-menu--accounts [role="menuitemradio"] .inbox-menu__label')
        .locator('xpath=./strong | self::span[not(strong)]'),
    ).toHaveText(['All accounts', 'Acme', 'Other']);
    await page.keyboard.press('Escape');
    const firstCount = messagesOf(account);
    const deleted = await page.evaluate(
      (id) => window.brief.disconnectConnector('slack', { retention: 'delete', accountId: id }),
      second,
    );
    expect(deleted.status).toBe('connected');
    await expect.poll(() => messagesOf(second), { timeout: 60_000 }).toBe(0);
    expect(messagesOf(account)).toBe(firstCount);
    expect(n('SELECT count(*) n FROM slack_emoji WHERE account_id=?', second)).toBe(0);

    // ── Disconnect, keeping the messages ──
    const heldEmoji = () =>
      n("SELECT count(*) n FROM slack_emoji WHERE account_id=? AND state='held' AND url IS NOT NULL", account);
    await expect.poll(heldEmoji, { timeout: CHECK_MS }).toBeGreaterThan(0);
    await openSettings(page, 'slack');
    await page.getByTestId(`account-slack-${KEY}-menu`).click();
    await page.getByTestId(`disconnect-slack-${KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    // The row reads Disconnected as soon as the account stops, before the Disconnect has released its browser session.
    // The dialog closes and the pending line goes only when the whole Disconnect has finished. A relaunch before that
    // leaves the Disconnect unfinished, and Brief then refuses Delete until it is finished.
    await expect(page.getByTestId('disconnect-dialog-slack')).toHaveCount(0, { timeout: 60_000 });
    await expect(page.getByTestId('pending-retention-slack')).toHaveCount(0);
    await expect(page.getByTestId(`account-slack-${KEY}-status`)).toContainText('Disconnected');

    // ── Relaunch: the kept messages stay, in Content and Inbox ──
    page = await launch();
    expect(messagesOf(account)).toBe(firstCount);
    expect(await inInbox(page, rec('Lunch?'))).toBe('available');
    expect(heldEmoji()).toBeGreaterThan(0);
    await openSettings(page, 'slack');
    await expect(page.getByTestId(`account-slack-${KEY}-status`)).toContainText('Disconnected', { timeout: 30_000 });

    // ── Delete the kept messages ──
    await page.getByTestId(`account-slack-${KEY}-menu`).click();
    await page.getByTestId(`delete-slack-${KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect.poll(() => messagesOf(account), { timeout: 60_000 }).toBe(0);
    await expect
      .poll(() => n("SELECT count(*) n FROM source_records WHERE kind='slack' AND state='live'"), { timeout: 60_000 })
      .toBe(0);
    await expect
      .poll(
        async () =>
          ((await page.evaluate(() => window.brief.search('Release'))).sourceHits ?? []).map((h) => h.recordId),
        { timeout: 60_000 },
      )
      .not.toContain(parent);
    expect(n('SELECT count(*) n FROM slack_emoji WHERE account_id=?', account)).toBe(0);
    await expect.poll(() => existsSync(join(dir, 'slack-emoji', account)), { timeout: 30_000 }).toBe(false);
  } finally {
    try {
      if (testInfo.status !== testInfo.expectedStatus)
        await testInfo.attach('slack-main-log', { body: output.join('').slice(-40_000), contentType: 'text/plain' });
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  }
});

/**
 * Reactions (add-emoji-reactions-and-picker 7.4) on the thread parent in #general, against the fixture Slack's own
 * record of the message's reactions.
 */
test('Slack reactions: add, custom and remove, confirmed from Slack', async ({}, testInfo) => {
  test.setTimeout(300_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  const output: string[] = [];
  let app: ElectronApplication | undefined;
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  const journal = (): number => n('SELECT count(*) n FROM message_reaction_requests');
  try {
    const launched = await launchSlackFixture(dir, output);
    app = launched.app;
    const page = launched.page;
    await connectSlackFixture(app, page, dir, SLACK_ACME);
    await chooseSlackConversations(page, slackAccountId(dir, SLACK_ACME), ['C1001']);
    await expect
      .poll(() => n("SELECT count(*) n FROM slack_messages WHERE body LIKE '%Release plan%'"), { timeout: CHECK_MS })
      .toBe(1);
    const parent = all<{ id: string; ts: string }>(
      "SELECT record_id id, ts FROM slack_messages WHERE body LIKE '%Release plan%'",
    )[0]!;
    /** Slack's own reactions on the parent. */
    const atSlack = () => slackFixture(app!).reactions('T0001', 'C1001', parent.ts);
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, parent.id);
    await expect(page.getByTestId('slack-thread')).toBeVisible({ timeout: 30_000 });
    const chip = (name: string | RegExp) =>
      page.getByTestId('slack-reactions').getByRole('button', { name, exact: true });
    // The custom emoji image is saved in the background; the picker shows the saved image.
    await expect
      .poll(() => n("SELECT count(*) n FROM slack_emoji WHERE name='party' AND state='held'"), { timeout: CHECK_MS })
      .toBe(1);

    // ── Add 👍 from the record's toolbar: the chip settles as confirmed with the count that Slack reports ──
    const actions = page.locator('.source-reader-actions');
    await actions.hover();
    await actions.getByRole('button', { name: 'React', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search emoji' }).fill('thumbs up');
    await page.locator('.emoji-picker').getByRole('button', { name: 'thumbs up', exact: true }).click();
    const thumbs = /^1 reaction with :(\+1|thumbsup):, you reacted$/;
    await expect(chip(thumbs)).toBeVisible({ timeout: 30_000 });
    await expect(chip(thumbs)).not.toHaveAttribute('data-request', /.+/);
    await expect(chip(thumbs)).toHaveText('👍 1');
    await expect.poll(atSlack).toEqual([{ name: '+1', users: ['U0001'] }]);
    await expect.poll(journal).toBe(0);

    // ── Add the workspace's custom party emoji from the row's own control ──
    await page.locator('.message-reactions-row').getByRole('button', { name: 'Add reaction' }).click();
    await page.getByRole('tab', { name: 'Custom emoji' }).click({ timeout: 30_000 });
    await page.locator('.emoji-picker').getByRole('button', { name: 'party', exact: true }).click();
    const party = chip('1 reaction with :party:, you reacted');
    await expect(party).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await atSlack()).map((r) => r.name).sort()).toEqual(['+1', 'party']);

    // ── Remove the own 👍 from its details: the chip goes, and Slack holds only the party emoji ──
    await chip(thumbs).click();
    await page.getByRole('button', { name: 'Remove your reaction' }).click();
    await expect.poll(atSlack, { timeout: 30_000 }).toEqual([{ name: 'party', users: ['U0001'] }]);
    await expect(chip(/^\d+ reactions? with :(\+1|thumbsup):/)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(journal).toBe(0);
  } finally {
    try {
      if (testInfo.status !== testInfo.expectedStatus)
        await testInfo.attach('slack-reactions-main-log', {
          body: output.join('').slice(-40_000),
          contentType: 'text/plain',
        });
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  }
});

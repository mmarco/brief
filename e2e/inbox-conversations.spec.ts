import {
  emailActions,
  openInboxFilter,
  revealEmailHistory,
  emailTargetPlaced,
  settledInboxFixtures,
} from './helpers/inbox';
/** Native Inbox grouping and exact reply navigation through existing test-only acquisition ports. */
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { TeamsStore } from '../src/db/teams/store';
import { reconcileTeamsReadPositions } from '../src/db/teams/teamsReadPositions';
import type { Db } from '../src/db/index';
import { refreshInbox } from './helpers/inbox';
import { openContent, openSettings } from './helpers/settings';
import { holdRequest } from './helpers/heldRequest';
import { createTestProfile } from './helpers/profileOwnership';
import { annaQ3IcloudMail, connectAppleMailFixture } from './helpers/fixtureMailSources';

import { readonlyCount } from './helpers/readonlySql';
import { launchServices } from './helpers/launchServices';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  defaultSixGmailMessages,
  gmailImportComplete,
} from './helpers/gmailFixtureMail';
import { chooseSlackConversations, SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import {
  addSlackCorpus,
  connectSlackFixtureWith,
  INBOX_CONVERSATIONS_IDS,
  inboxConversationsCorpus,
} from './helpers/slackFixtureConversations';
const go = (page: Page, hash: string) =>
  page.evaluate((hash) => {
    location.hash = hash;
  }, hash);
const countRows = (profile: string, query: string): number => readonlyCount(join(profile, 'brief.db'), query);

/**
 * Brief on `profile` with the fixture pages (add-browser-session-sources tasks 17.1, 17.5): stock Electron on macOS
 * and Linux, the Windows launcher on Windows.
 */
async function launchFixture(profile: string, env: Record<string, string>): Promise<ElectronApplication> {
  return process.platform === 'win32'
    ? ((await launchServices(profile, env)) as unknown as ElectronApplication)
    : electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: { ...process.env, ...env } });
}

/** Signs in to the fixture Google account over the removed gog fixture's default six; returns when they are held. */
async function connectGmailSix(app: ElectronApplication, page: Page, profile: string): Promise<void> {
  await connectGoogleFixture(app, page, profile, undefined, {
    beforeSignIn: async () => {
      await clearFixtureMailbox(app);
      await addGmailMessages(app, defaultSixGmailMessages());
    },
  });
  await gmailImportComplete(page);
  await expect
    .poll(() =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count),
    )
    .toBe(6);
}

/**
 * Signs in to the fixture Slack workspace Acme with the removed Slack helper `inbox-conversations` scenario and chooses its
 * conversations; returns when the first import is done.
 */
async function connectSlackInboxConversations(app: ElectronApplication, page: Page, profile: string): Promise<void> {
  await connectSlackFixtureWith(app, page, profile, () =>
    addSlackCorpus(app, SLACK_ACME.team, inboxConversationsCorpus(Date.now())),
  );
  await chooseSlackConversations(page, slackAccountId(profile, SLACK_ACME), INBOX_CONVERSATIONS_IDS);
}

for (const source of ['gmail', 'apple-mail'] as const)
  test(`${source} Inbox uses the email name while Content keeps its identity label`, async ({}, info) => {
    test.setTimeout(240_000);
    // Apple Mail signs in to the fixture iCloud (task 17.10), which gets the removed local fixture's "Q3 launch sync"
    // from Anna Lopez.
    const owned = createTestProfile();
    const profile = owned.profileDir;
    let app: ElectronApplication | undefined;
    try {
      app = await launchFixture(
        profile,
        source === 'gmail' ? { BRIEF_GMAIL_FIXTURE: '1' } : { BRIEF_APPLE_MAIL_FIXTURE: '1' },
      );
      const page = await app.firstWindow();
      const address = 'anna@example.com';
      await page.waitForFunction(() => !!window.brief);
      await page.setViewportSize({ width: 1440, height: 900 });
      if (source === 'gmail') await connectGmailSix(app, page, profile);
      else await connectAppleMailFixture(app, page, profile, [annaQ3IcloudMail(Date.now())]);
      // The fixture Apple Account never reaches the settled state settledInboxFixtures reads; its connect above waited
      // for its messages.
      if (source === 'gmail') await settledInboxFixtures(page, [source]);
      await go(page, `/inbox?source=${source}&mode=standard`);
      const row = page.getByTestId('inbox-row').filter({ hasText: 'Q3 launch sync' });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await expect(row.locator('.inbox-row__name')).toHaveText('Anna Lopez');
      // Two lines and no third (compact-inbox-density-and-controls D1).
      await expect(row.locator('.inbox-row__line')).toHaveCount(2);
      await expect(row.locator('.inbox-row__line1')).toHaveCount(1);
      await expect(row.locator('.inbox-row__line2')).toHaveCount(1);
      const avatar = row.locator('..').getByTestId('inbox-row-person');
      await expect(avatar.locator('img')).toHaveCount(0);
      await avatar.hover();
      await expect(page.getByTestId('inbox-person-card')).toContainText(`Here as ${address}`);
      await expect(page.getByTestId('inbox-person-card')).toContainText('Not on your contact cards');
      await page.mouse.move(900, 800);
      await page.screenshot({ path: info.outputPath(`${source}-sender-name.png`), animations: 'disabled' });
      await openContent(page);
      await page.getByRole('tab', { name: source === 'gmail' ? /^Gmail/ : /Apple Mail/ }).click();
      const contentRow = page.getByRole('link').filter({ hasText: 'Q3 launch sync' }).first();
      await expect(contentRow).toContainText(address);
    } finally {
      await app?.close();
      owned.cleanup();
    }
  });
/**
 * Whether `target` lies inside the scroller's box (`whole`), or at least its start does (`start`: a body taller than
 * the reading area shows its start). Bounding boxes, not toBeVisible(): a row clipped by the scroller is still visible.
 */
async function insideScroller(
  page: Page,
  target: Locator,
  scroller: string,
  mode: 'whole' | 'start' = 'whole',
): Promise<boolean> {
  const [box, view] = await Promise.all([target.boundingBox(), page.locator(scroller).first().boundingBox()]);
  if (!box || !view) return false;
  const top = box.y >= view.y - 1 && box.y < view.y + view.height;
  return mode === 'start' ? top : top && box.y + box.height <= view.y + view.height + 1;
}
test('grouped mail and chat preserve exact targets, per-original replies, files policy and Back', async ({}, info) => {
  test.setTimeout(480_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-inbox-conversations-fixture-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launchFixture(profile, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_SLACK_FIXTURE: '1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectGmailSix(app, page, profile);
    // A newer sent context remains the preview while the older Inbox email is the only target.
    const before = await page.evaluate(() => window.brief.listInboxConversations({ source: 'gmail', limit: 50 }));
    const original = before.rows.find((row) => row.messageCount === 2)!;
    expect(original).toBeTruthy();
    const fixture = new Database(join(profile, 'brief.db'));
    fixture
      .prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='INBOX'")
      .run(original.representative.id);
    fixture
      .prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'SENT')")
      .run(original.representative.id);
    fixture.close();
    const mails = await page.evaluate(() => window.brief.listInboxConversations({ source: 'gmail', limit: 50 }));
    const mailGroup = mails.rows.find((row) => row.key === original.key)!;
    expect(mailGroup.targetId).not.toBe(mailGroup.representative.id);
    expect(mailGroup.messageCount).toBe(1);
    expect(mails.messageCount).toBe(5);
    await go(page, '/inbox?source=gmail&mode=standard');
    await expect(page.getByTestId('inbox-row')).toHaveCount(5);
    await expect(page.getByTestId('page-label')).toContainText('5 conversations');
    await page.evaluate((id) => window.brief.setRecordRead(id, false), mailGroup.targetId);
    await go(page, `/inbox?source=gmail&record=${encodeURIComponent(mailGroup.targetId)}`);
    await expect(page.getByTestId('inbox-email-history')).toBeVisible();
    await expect(page.locator('.inbox-email--selected')).toHaveCount(1);
    await expect(page.getByTestId('content-body')).toBeVisible();
    const mailMessage = page.locator(`[data-inbox-email="${mailGroup.targetId}"]`);
    const mailActions = emailActions(page, mailGroup.targetId);
    await test.step('target stays in the viewport after its body loads', async () => {
      // DOM visibility includes rows clipped by the reader's scroller: compare boxes (improve-inbox-reply-composers D3).
      // The target's header and the start of its body: the message itself may be taller than the reading area.
      const scroller = '.inbox-email-history .inbox-history-list';
      const header = mailActions,
        body = mailMessage.getByTestId('content-body');
      await expect(header).toBeInViewport();
      await expect.poll(() => insideScroller(page, body, scroller, 'start')).toBe(true);
      await expect.poll(() => emailTargetPlaced(mailMessage)).toBe(true);
      // A second later, still inside the 5 s pin and with no input, the target stays in view.
      await page.waitForTimeout(1_000);
      await expect(header).toBeInViewport();
      expect(await insideScroller(page, body, scroller, 'start')).toBe(true);
      expect(await emailTargetPlaced(mailMessage)).toBe(true);
    });
    await test.step('an untouched reader reply box creates nothing', async () => {
      // Inbox email offers Reply, Reply all and Forward right after the message (dock-assistant-beside-search).
      await page.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true }).click();
      const box = page.getByRole('region', { name: 'Reply box', exact: true });
      await expect(box).toBeVisible();
      await expect(box.getByRole('button', { name: /^Reply\. Choose Reply, Reply all or Forward$/ })).toBeVisible();
      await page.waitForTimeout(500);
      expect(countRows(profile, 'SELECT count(*) n FROM email_compose_drafts')).toBe(0);
      expect(countRows(profile, 'SELECT count(*) n FROM chat_drafts')).toBe(0);
    });
    await expect(page.getByTestId('conversation-reader-frame').locator('.reader-pane-title')).not.toHaveText(
      'Loading conversation…',
    );
    await expect(
      page.getByTestId('conversation-reader-frame').locator('[data-testid="inbox-toggle-read"]'),
    ).toHaveCount(0);
    await expect(mailActions.getByRole('button', { name: 'Mark unread', exact: true })).toBeAttached();
    const mailStar = mailActions.getByRole('button', { name: 'Star', exact: true });
    await expect(mailStar).toBeEnabled();
    await expect(mailStar).not.toHaveAttribute('aria-disabled');
    // A Gmail star syncs to STARRED (WS-03 PR4): an unstarred message names no status, a starred one is Synced.
    await expect(mailStar).toHaveAttribute('title', /^Star(red)? \(S\)( · Synced)?$/);
    await mailActions.hover();
    await mailActions.getByRole('button', { name: 'Show more' }).click();
    await expect(page.getByText('Future mail actions · Placeholders')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeDisabled();
    await page.keyboard.press('Escape');
    // Body hydration can still remeasure the selected row; reveal context after the list settles.
    await revealEmailHistory(page);
    const laterMailToggle = page.locator(`[data-inbox-email="${mailGroup.representative.id}"] .inbox-email-toggle`);
    await expect
      .poll(async () => {
        await page.locator('.inbox-email-history .inbox-history-list').evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return laterMailToggle.count();
      })
      .toBe(1);
    await expect(laterMailToggle).toHaveAttribute('aria-expanded', 'false');
    await page.screenshot({ animations: 'disabled', path: info.outputPath('inbox-mail-1440.png') });
    await laterMailToggle.click();
    await expect(laterMailToggle).toHaveAttribute('aria-expanded', 'true');
    await page.locator('.inbox-email-history .inbox-history-list').evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(mailMessage.locator('.mail-reader__body')).toBeVisible();
    await expect
      .poll(() => {
        const db = new Database(join(profile, 'brief.db'), { readonly: true });
        try {
          return (db.prepare('SELECT count(*) n FROM record_read_state WHERE read=1').get() as { n: number }).n;
        } finally {
          db.close();
        }
      })
      .toBe(1);
    await connectSlackInboxConversations(app, page, profile);
    const sql = <T = { n: number }>(query: string) => {
      const db = new Database(join(profile, 'brief.db'), { readonly: true });
      try {
        return db.prepare(query).all() as T[];
      } finally {
        db.close();
      }
    };
    await expect
      .poll(() => sql('SELECT count(*) n FROM slack_accounts WHERE first_import_done_at IS NOT NULL')[0]?.n, {
        // The browser path walks 59 conversations through the fixture web client's pacing.
        timeout: 300_000,
      })
      .toBe(1);
    const groupRecord = sql<{ id: string; account: string }>(
      "SELECT record_id id,account_id account FROM slack_messages WHERE conversation_id='G1TRIO' LIMIT 1",
    )[0]!;
    await go(
      page,
      `/inbox?source=slack&account=${encodeURIComponent(groupRecord.account)}&record=${encodeURIComponent(groupRecord.id)}`,
    );
    const groupHeading = page.getByTestId('conversation-reader-frame').locator('.reader-pane-title');
    const people = groupHeading.locator('a[href*="/contact/"]');
    await expect(people).toHaveCount(2);
    await expect(groupHeading).toContainText(/Ana, (Dev|devp)/);
    await people.first().hover();
    await expect(page.locator('.contact-profile-card')).toBeVisible();
    await people.first().focus();
    await expect(people.first()).toBeFocused();
    await expect(page.locator('.contact-profile-card')).toBeVisible();
    await people.last().press('Enter');
    await expect(page).toHaveURL(/\/contact\//);
    const native = sql<{ id: string; account: string; ts: string; parent: string }>(
      "SELECT record_id id,account_id account,ts,thread_ts parent FROM slack_messages WHERE normalized_preview='Inbox reply 1.1'",
    )[0]!;
    expect(native).toBeTruthy();
    await go(page, '/inbox?source=slack&mode=standard');
    // An Inbox page holds 25 conversations (INBOX_PAGE_SIZE, speed-inbox-and-unread).
    await expect(page.getByTestId('inbox-row')).toHaveCount(25);
    await expect(page.getByTestId('page-label')).toContainText('conversations');
    await page.getByTestId('page-next').click();
    await expect(page.getByTestId('page-label')).toContainText('Page 2');
    expect(await page.getByTestId('inbox-row').count()).toBeLessThanOrEqual(25);
    await go(
      page,
      `/inbox?source=slack&account=${encodeURIComponent(native.account)}&record=${encodeURIComponent(native.id)}`,
    );
    const marker = page.locator(`[data-inbox-message="${native.id}"] [data-testid="inbox-attention-marker"]`);
    await expect(marker).toBeVisible();
    const replyRow = page.locator(`[data-chat-record="${native.id}"]`);
    await expect(replyRow).toContainText('Inbox reply 1.1');
    await expect(page.getByRole('complementary', { name: 'Thread' })).toHaveCount(1);
    const pane = page.getByRole('complementary', { name: 'Thread' });
    const threadHistory = pane.getByTestId('inbox-thread-history');
    // In Inbox, Thread replaces the channel in the reader column and its Back control names the channel
    // (dock-assistant-beside-search, inbox-conversations).
    const closeThread = pane.getByRole('button', { name: /^Back to / });
    await expect(pane).toHaveCount(1);
    await expect(threadHistory).toContainText('Inbox reply 1.1');
    await expect(closeThread).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(0);
    await go(page, '/inbox?source=slack&mode=standard');
    await expect(page.getByTestId('inbox-conversation-reader')).toHaveCount(0);
    await go(
      page,
      `/inbox?source=slack&account=${encodeURIComponent(native.account)}&record=${encodeURIComponent(native.id)}`,
    );
    await expect(pane).toHaveCount(1);
    await expect(pane.getByTestId('inbox-attention-marker')).toHaveText('Selected Inbox message');
    await expect
      .poll(() =>
        insideScroller(page, pane.getByTestId('inbox-attention-marker'), '.inbox-discussion > .inbox-history-list'),
      )
      .toBe(true);
    const checkReplyLayout = async () => {
      await expect
        .poll(() =>
          replyRow.evaluate((row) => {
            const avatar = row.querySelector('.avatar')!.getBoundingClientRect();
            const sender = row.querySelector('header strong')!.getBoundingClientRect();
            const time = row.querySelector('header time')!.getBoundingClientRect();
            const body = row.querySelector('[data-testid="content-body"]')!.getBoundingClientRect();
            const toolbar = row.querySelector('.chat-message-actions')!;
            const actions = toolbar.getBoundingClientRect();
            const history = row.closest('.inbox-history-list')!;
            const clear = actions.bottom <= body.top || actions.top >= body.bottom;
            return {
              avatarBesideText: avatar.width === 36 && avatar.right < sender.left && avatar.bottom >= body.top + 8,
              aligned: Math.abs(sender.left - body.left) <= 1 && time.top < body.top,
              compact: body.top - sender.bottom <= 10,
              clear: clear || {
                bodyTop: body.top,
                bodyBottom: body.bottom,
                actionsTop: actions.top,
                actionsBottom: actions.bottom,
                position: getComputedStyle(toolbar).position,
              },
              horizontalOverflow: history.scrollWidth - history.clientWidth,
            };
          }),
        )
        .toEqual({ avatarBesideText: true, aligned: true, compact: true, clear: true, horizontalOverflow: 0 });
    };
    await checkReplyLayout();
    const draftsBefore = countRows(profile, 'SELECT count(*) n FROM chat_drafts');
    const box = page.getByRole('region', { name: 'Reply box', exact: true });
    // The rich editor is visible. Its hidden Markdown source still identifies the thread target.
    const expectThreadReply = async () => {
      await expect(box.getByRole('textbox', { name: 'Reply message' })).toHaveAttribute('data-placeholder', 'Reply…');
      await expect(box.locator('textarea[aria-label="Message source"]')).toHaveAttribute(
        'placeholder',
        'Reply in thread…',
      );
    };
    await expectThreadReply();
    await page.waitForTimeout(500);
    expect(countRows(profile, 'SELECT count(*) n FROM chat_drafts')).toBe(draftsBefore);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('inbox-exact-reply-1440.png') });

    // Closing an exact reply restores the conversation window. A summary opens one bounded pane.
    await closeThread.click();
    await expect(pane).toHaveCount(0);
    const main = page.locator('.inbox-chat-history > .inbox-history-list');
    const findSummary = async (text: string) => {
      await main.evaluate((el) => {
        el.scrollTop = 0;
      });
      const summary = page.locator('.inbox-chat-history .inbox-reply-toggle').filter({ hasText: text });
      await expect
        .poll(
          () =>
            main.evaluate((el, label) => {
              const target = [...el.querySelectorAll<HTMLElement>('.inbox-reply-toggle')].find((node) =>
                node.textContent?.includes(label),
              );
              if (!target) {
                el.scrollTop += el.clientHeight * 0.7;
                return false;
              }
              const box = target.getBoundingClientRect(),
                view = el.getBoundingClientRect();
              if (box.top >= view.top && box.bottom <= view.bottom) return true;
              el.scrollTop += box.top - view.top - el.clientHeight / 2;
              return false;
            }, text),
          { timeout: 10000 },
        )
        .toBe(true);
      return summary;
    };
    // An expanded reader is wide enough for two panes, yet Thread still replaces the channel: Channel and Thread are
    // never adjacent message panes in Inbox (dock-assistant-beside-search, inbox-conversations).
    await page.getByRole('button', { name: 'Expand reader' }).click();
    const otherSummary = await findSummary('3 replies');
    await otherSummary.click();
    await expect(pane).toHaveCount(1);
    await expect(threadHistory).toContainText('Inbox reply 3.1');
    await expect(page.getByTestId('inbox-thread-history')).toHaveCount(1);
    await expect(box.getByRole('textbox', { name: 'Reply message' })).not.toBeFocused();
    expect(countRows(profile, 'SELECT count(*) n FROM chat_drafts')).toBe(draftsBefore);
    await expect(main).toBeHidden();
    await closeThread.click();
    await expect(pane).toHaveCount(0);
    await expect(main).toBeVisible();
    const longSummary = await findSummary('120 replies');
    const switchPosition = await main.evaluate((el) => el.scrollTop);
    await longSummary.click();
    await expect(pane).toHaveCount(1);
    await expect(threadHistory).not.toContainText('Inbox reply 3.1');
    await expect(page.getByTestId('inbox-thread-history')).toHaveCount(1);
    await expect(threadHistory.getByRole('button', { name: 'Load earlier', exact: true })).toBeVisible();
    await threadHistory.getByRole('button', { name: 'Load earlier', exact: true }).click();
    await expect(threadHistory.getByRole('button', { name: 'Load earlier', exact: true })).toBeEnabled();
    expect(countRows(profile, 'SELECT count(*) n FROM chat_drafts')).toBe(draftsBefore);
    await closeThread.focus();
    await page.keyboard.press('Escape');
    await expect(pane).toHaveCount(0);
    await expect(longSummary).toBeFocused();
    await expect
      .poll(() => main.evaluate((el, before) => Math.abs(el.scrollTop - before), switchPosition))
      .toBeLessThanOrEqual(1);

    await go(page, `/inbox?source=slack&account=${encodeURIComponent(native.account)}`);
    await expect(page.getByTestId('inbox-close-reader')).toHaveCount(0);
    await go(
      page,
      `/inbox?source=slack&account=${encodeURIComponent(native.account)}&record=${encodeURIComponent(native.id)}`,
    );
    await expect(pane).toHaveCount(1);
    const replyRecord = pane.locator(`[data-chat-record="${native.id}"]`);
    await replyRecord.hover();
    await expect(replyRecord.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
    // The original can focus the thread's reply field. A held reply already shares that field.
    const originalMessage = pane.locator('.inbox-thread-original');
    await originalMessage.hover();
    await originalMessage.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(box.getByRole('textbox', { name: 'Reply message' })).toBeFocused();
    await expectThreadReply();
    expect(page.url()).toContain('#/inbox');
    expect(page.url()).not.toContain('/chat/conversation');
    expect(countRows(profile, 'SELECT count(*) n FROM chat_drafts')).toBe(draftsBefore);

    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(pane).toBeVisible();
      await expect(closeThread).toBeVisible();
      await checkReplyLayout();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`inbox-thread-${width}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(800);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('inbox-thread-200-percent.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));

    // A tall original cannot displace the selected reply from its own bounded window.
    const tall = new Database(join(profile, 'brief.db'));
    tall
      .prepare(
        'UPDATE slack_messages SET normalized_body=? WHERE account_id=? AND conversation_id=(SELECT conversation_id FROM slack_messages WHERE record_id=?) AND ts=?',
      )
      .run('Held original context.\n\n'.repeat(400), native.account, native.id, native.parent);
    tall.close();
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await expect(pane).toHaveCount(1);
    await expect
      .poll(() =>
        insideScroller(page, pane.getByTestId('inbox-attention-marker'), '.inbox-discussion > .inbox-history-list'),
      )
      .toBe(true);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('inbox-tall-original-exact-reply.png') });
    await info.attach('grouped-inbox', {
      body: JSON.stringify({
        mailGroups: mails.conversationCount,
        mailMessages: mails.messageCount,
        exactReply: true,
        oneThreadPane: true,
        pageBound: 25,
      }),
      contentType: 'application/json',
    });
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// speed-inbox-and-unread D5: choosing a row marks it read at once; a chat marks its whole conversation locally,
// and an explicit Mark unread made while that runs survives it.
test('choosing an Inbox row marks it read at once and a chat marks its conversation', async ({}, info) => {
  test.setTimeout(480_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-inbox-read-on-choosing-'));
  let app: ElectronApplication | undefined;
  const sql = <T = Record<string, unknown>>(query: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const readOf = (id: string): number | undefined =>
    sql<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', id)[0]?.read;
  try {
    app = await launchFixture(profile, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_SLACK_FIXTURE: '1' });
    const launched = app;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    const rowOf = async (key: string) =>
      page.locator(`[data-inbox-record="${await page.evaluate((key) => CSS.escape(key), key)}"]`);
    const setUnread = (ids: string[]) =>
      page.evaluate((ids) => Promise.all(ids.map((id) => window.brief.setRecordRead(id, false))), ids);

    // ── Mail: only the chosen target is marked, and the row shows it at once ──
    await connectGmailSix(launched, page, profile);
    const mails = await page.evaluate(() => window.brief.listInboxConversations({ source: 'gmail', limit: 25 }));
    await setUnread(mails.rows.map((row) => row.targetId));
    const unreadMails = await page.evaluate(() => window.brief.listInboxConversations({ source: 'gmail', limit: 25 }));
    // A thread with one unread message is drawn read once its target is (a second unread one would keep it unread).
    const mail = unreadMails.rows.find((row) => row.unreadCount === 1);
    expect(mail, 'a Gmail conversation with one unread message').toBeTruthy();
    await go(page, '/inbox?source=gmail&mode=standard');
    const mailRow = await rowOf(mail!.key);
    await expect(mailRow).toHaveAttribute('data-unread', 'true');
    await mailRow.click();
    await expect(mailRow).not.toHaveAttribute('data-unread', 'true', { timeout: 500 });
    await expect.poll(() => readOf(mail!.targetId)).toBe(1);

    // ── Slack: choosing a conversation marks every message it held unread ──
    await connectSlackInboxConversations(launched, page, profile);
    await expect
      .poll(() => sql('SELECT count(*) n FROM slack_accounts WHERE first_import_done_at IS NOT NULL')[0]?.n, {
        // The browser path walks 59 conversations through the fixture web client's pacing.
        timeout: 300_000,
      })
      .toBe(1);
    const messagesOf = (conversation: string) =>
      sql<{ id: string; preview: string }>(
        'SELECT record_id id,normalized_preview preview FROM slack_messages WHERE conversation_id=? AND system=0 ORDER BY ts',
        conversation,
      );
    /** Opens Slack's Unread filter afresh and pages to the conversation's row, which must be drawn unread. */
    const findUnreadRow = async (conversation: string) => {
      const target = await page.evaluate(
        (id) => window.brief.resolveInboxConversationTarget({ scope: { source: 'slack' }, recordId: id }),
        messagesOf(conversation).at(-1)!.id,
      );
      expect(target, `${conversation} is in the Slack Inbox`).toBeTruthy();
      const row = await rowOf(target!.key);
      await go(page, '/inbox/unread?source=slack&mode=standard');
      await refreshInbox(page);
      await expect(page.getByTestId('inbox-row').first()).toBeVisible();
      const nextPage = page.getByTestId('page-next');
      for (let next = 2; !(await row.isVisible()) && (await nextPage.count()) && (await nextPage.isEnabled()); next++) {
        await page.getByTestId('page-next').click();
        await expect(page.getByTestId('page-label')).toHaveAttribute('data-page', String(next));
      }
      await expect(row).toHaveAttribute('data-unread', 'true');
      return row;
    };
    const trio = messagesOf('G1TRIO');
    expect(trio.length, 'the group DM holds several messages').toBeGreaterThan(1);
    await setUnread(trio.map((m) => m.id));
    const trioRow = await findUnreadRow('G1TRIO');
    const readPoints = () =>
      sql('SELECT conversation_id id,last_read FROM slack_conversations ORDER BY conversation_id');
    const readPointsBefore = readPoints();
    // Since v1.104 Unread has no scope line: the pager's label holds the total ("1–25 of 34 conversations").
    const scopeLine = page.getByTestId('page-label').first();
    const conversationTotal = async () => Number((await scopeLine.textContent())?.match(/(\d+) conversations?/)?.[1]);
    // The Unread conversation total of the shown scope, as main gives it to the list.
    const unreadConversations = () =>
      page.evaluate(
        async () =>
          (await window.brief.listInboxConversations({ source: 'slack', mode: 'standard', unread: true, limit: 1 }))
            .conversationCount,
      );
    const totalBefore = await conversationTotal();
    expect(await unreadConversations()).toBe(totalBefore);
    await trioRow.click();
    // Unread keeps the chosen conversation where it was, drawn read, until the list is next read explicitly.
    await expect(trioRow).not.toHaveAttribute('data-unread', 'true', { timeout: 500 });
    await expect(trioRow).toBeVisible();
    await expect(page.getByTestId('inbox-reader-bar')).toBeVisible();
    await expect.poll(() => trio.map((m) => readOf(m.id)), { timeout: 30000 }).toEqual(trio.map(() => 1));
    // Brief's local read state only: Slack's own read points are not written.
    expect(readPoints()).toEqual(readPointsBefore);
    // The read job's change re-read the counts: the conversation total dropped at once, and the read row stays until
    // Refresh. Since v1.104 the total is in the pager's label, which never names a total below its last shown row
    // (pageLabel): the trio is on page 2 and stays there, drawn read, so the label keeps its number until Refresh.
    await expect.poll(unreadConversations).toBe(totalBefore - 1);
    await expect(trioRow).toBeVisible();
    await expect(trioRow).not.toHaveAttribute('data-unread', 'true');
    await refreshInbox(page);
    await expect(trioRow).toHaveCount(0);
    await expect.poll(conversationTotal).toBe(totalBefore - 1);
    // The retired Chat Unread address opens Inbox Unread (consolidate-inbox-filters), which no longer holds the trio.
    await go(page, '/chat/unread?source=slack&mode=standard');
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(
      page
        .getByTestId('inbox-row')
        .first()
        .or(
          page.getByText(
            'No unread messages in Inbox for this selection. Unread messages outside Inbox stay in their conversations.',
          ),
        ),
    ).toBeVisible();
    await expect(trioRow).toHaveCount(0);

    // ── An explicit Mark unread made while the conversation is being marked survives it ──
    const design = messagesOf('C1DESIGN');
    expect(design.length, 'the channel holds many messages').toBeGreaterThan(20);
    await setUnread(design.map((m) => m.id));
    const designRow = await findUnreadRow('C1DESIGN');
    const readJobs = () => page.evaluate(() => window.brief.chatReadJobs());
    const jobsBefore = new Set((await readJobs()).map((job) => job.id));
    await designRow.click();
    // The explicit choice goes in once the job has taken its snapshot, as a person's would.
    let job: Awaited<ReturnType<typeof readJobs>>[number] | undefined;
    await expect
      .poll(async () => {
        job = (await readJobs()).find((j) => !jobsBefore.has(j.id));
        return job;
      })
      .toBeTruthy();
    const kept = design[0]!.id;
    await page.evaluate((id) => window.brief.setRecordRead(id, false), kept);
    const runningWhenUnread = job!.state !== 'complete';
    await expect
      .poll(async () => (await readJobs()).find((j) => j.id === job!.id)?.state, { timeout: 60000 })
      .toBe('complete');
    expect(readOf(kept)).toBe(0);
    expect(design.filter((m) => m.id !== kept).every((m) => readOf(m.id) === 1)).toBe(true);
    await info.attach('read-on-choosing', {
      body: JSON.stringify({ mail: true, trio: trio.length, design: design.length, runningWhenUnread }),
      contentType: 'application/json',
    });
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// speed-inbox-and-unread D2: Inbox and Inbox Unread draw page 1 from the window's warm store, and an account
// deleted in Settings never shows, even for a frame.
test('Inbox and Unread open warm, and a deleted account never shows', async ({}, info) => {
  test.setTimeout(180000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-inbox-warm-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launchFixture(profile, { BRIEF_GMAIL_FIXTURE: '1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    const inboxLink = page.locator('.sidebar__nav a[href="#/inbox"]'),
      prioritiesLink = page.locator('.sidebar__nav a[href="#/"]'),
      standardTab = page.getByRole('tab', { name: 'Standard', exact: true }),
      // Conversation rows only: since v1.104 the list also holds the Always group's subheader.
      attentionRows = page.getByTestId('inbox-attention-list').locator(':scope > li .brief-inbox__item[data-row-id]'),
      rows = page.getByTestId('inbox-row');
    const openStandard = async (): Promise<void> => {
      await inboxLink.click();
      await standardTab.click();
    };
    await connectGmailSix(app, page, profile);
    const all = await page.evaluate(() =>
      window.brief.listInboxConversations({ mode: 'standard', unread: false, limit: 25 }),
    );
    expect(all.rows.length, 'All holds more conversations than Unread will').toBeGreaterThan(1);
    // The fixture's mail arrives read: one unread conversation tells Unread's page from All's.
    await page.evaluate((id) => window.brief.setRecordRead(id, false), all.rows[0]!.targetId);
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (await window.brief.listInboxConversations({ mode: 'standard', unread: true, limit: 25 })).rows.length,
        ),
      )
      .toBe(1);
    // Fixture senders are Unknown, which is muted by default. With Unknown handled as usual, an Always rule puts the
    // unread conversation in Needs your attention, for All and for Unread.
    await page.evaluate(async (conversation) => {
      await window.brief.setContactLevelDefaults({ unknown: 'usual' });
      await window.brief.setConversationAttention({ conversation, level: 'always' });
    }, all.rows[0]!.conversation);
    await expect
      .poll(() =>
        page.evaluate(
          async () =>
            (
              await window.brief.listInboxConversations({
                mode: 'prioritized',
                unread: true,
                bucket: 'attention',
                limit: 25,
              })
            ).rows.length,
        ),
      )
      .toBe(1);
    const waiting = await page.evaluate(
      async () =>
        (
          await window.brief.listInboxConversations({
            mode: 'prioritized',
            unread: false,
            bucket: 'attention',
            limit: 25,
          })
        ).rows.length,
    );
    expect(waiting, 'All has a conversation that waits').toBeGreaterThan(0);
    // The read choice above is announced for the Gmail account 150 ms later, as below, and that announcement already
    // schedules the warm store's refill. Window focus is another of its re-read triggers: firing it too makes sure
    // the warm re-read runs after the read choice, whatever the announcement's timing.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    // The re-read runs 1 s after the last trigger; 2 s leaves it time to answer.
    await page.waitForTimeout(2000);
    await go(page, '/');
    await expect(page).toHaveURL(/#\/$/);

    // Every Inbox read is held in main from here: whatever the lists draw comes from the warm store.
    // (A wall-clock bound cannot tell: the fixture's reads answer well inside 300 ms either way.)
    const held = await holdRequest(app, 'brief:listInboxConversations');
    // ── Inbox, Prioritized: waiting rows draw without waiting for a reader read ──
    await inboxLink.click();
    await expect(attentionRows).toHaveCount(waiting);
    // For your information and Muted by rule stay collapsed (v1.104): no rows of theirs draw.
    await expect(page.getByTestId('inbox-caught-up-list')).toHaveCount(0);
    await expect(page.getByTestId('inbox-muted-list')).toHaveCount(0);
    // ── Inbox, Standard: page 1 is one click away ──
    await standardTab.click();
    await expect(rows).toHaveCount(all.rows.length);
    // ── Unread after a visit to Priorities ──
    await prioritiesLink.click();
    await expect(page).toHaveURL(/#\/$/);
    // Unread opens from the Filters row (move-unread-starred-to-filters).
    await inboxLink.click();
    await openInboxFilter(page, 'Unread');
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(attentionRows).toHaveCount(1);
    await standardTab.click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-unread', 'true');
    // The quiet refresh of page 1 was asked for, and none of those reads has answered yet.
    const heldReads = await held.calls();
    expect(heldReads).toBeGreaterThan(0);
    await held.release();
    await expect(rows).toHaveCount(1);

    // ── An ordinary committed change keeps the prepared pages (memoize-unchanged-inbox-reads D6) ──
    // Reads are held, so only a kept prepared page can draw Inbox. Marking a second conversation unread commits a
    // read choice that main announces for the Gmail account 150 ms later, without the removal hint.
    await prioritiesLink.click();
    await expect(page).toHaveURL(/#\/$/);
    const heldAfterChange = await holdRequest(app, 'brief:listInboxConversations');
    await page.evaluate((id) => window.brief.setRecordRead(id, false), all.rows[1]!.targetId);
    // Past the 150 ms announcement, short of the 1 s refill (which would only ask for a held read anyway).
    await page.waitForTimeout(500);
    await openStandard();
    await expect(rows).toHaveCount(all.rows.length);
    await heldAfterChange.release();

    // ── Disconnect Gmail with Delete, then open Inbox: no row of it ever appears ──
    // Reads are held again, so no warm re-read can replace the prepared pages first: only dropping the
    // deleted account's pages keeps its rows off screen.
    const heldAfterDelete = await holdRequest(app, 'brief:listInboxConversations');
    await openSettings(page, 'google');
    await page.getByTestId('google-account-fixture-user@gmail.com-menu').click();
    await page.getByTestId('disconnect-google-fixture-user@gmail.com').click();
    await page.getByTestId('delete-imported-data').check();
    await page.getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId('google-account-fixture-user@gmail.com')).toHaveCount(0);
    // Watch every DOM insertion from before the click, so a row drawn for one frame is caught too.
    await page.evaluate(() => {
      const w = window as unknown as { __inboxRowSeen: boolean };
      w.__inboxRowSeen = false;
      const row = '[data-testid="inbox-row"]';
      new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes)
            if (node instanceof Element && (node.matches(row) || node.querySelector(row))) w.__inboxRowSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await inboxLink.click();
    // The prepared rows from the deleted account are gone while reads remain held.
    await expect(attentionRows).toHaveCount(0);
    await standardTab.click();
    const sample = async (): Promise<number[]> => {
      const counts: number[] = [];
      for (let i = 0; i < 5; i++) {
        counts.push(await rows.count());
        await page.waitForTimeout(200);
      }
      return counts;
    };
    // Five samples over 1 s while the reads are held, then five more once they answer.
    const samples = [...(await sample())];
    await heldAfterDelete.release();
    samples.push(...(await sample()));
    expect(samples).toEqual(samples.map(() => 0));
    expect(await page.evaluate(() => (window as unknown as { __inboxRowSeen: boolean }).__inboxRowSeen)).toBe(false);
    await expect(page.getByTestId('inbox-list-head')).toBeVisible();
    await expect(rows).toHaveCount(0);
    await info.attach('warm-inbox', {
      body: JSON.stringify({ warmInbox: true, warmUnread: true, heldReads, deletedSamples: samples }),
      contentType: 'application/json',
    });
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

// unify-teams-shared-surfaces 5.7 (inbox-conversations delta): Teams conversations are rows of the one Inbox list. They
// load after the mail rows without taking the list's height, open in the shared reader and send no read marker to Teams.
test('Teams rows join the one Inbox list, keep its height and open in the shared reader', async ({}, info) => {
  test.setTimeout(180000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-inbox-teams-'));
  let app: ElectronApplication | undefined;
  try {
    app = await launchFixture(profile, { BRIEF_GMAIL_FIXTURE: '1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectGmailSix(app, page, profile);
    await go(page, '/inbox?mode=standard');
    const list = page.getByTestId('inbox-list');
    const rows = list.getByTestId('inbox-row');
    // The six fixture messages are fewer conversations: a thread groups some of them.
    const mail = (
      await page.evaluate(() => window.brief.listInboxConversations({ mode: 'standard', unread: false, limit: 25 }))
    ).rows.length;
    expect(mail).toBeGreaterThan(1);
    await expect(rows).toHaveCount(mail);
    const before = (await list.boundingBox())?.height ?? 0;
    expect(before).toBeGreaterThan(0);
    // A Teams account of the fixture work Microsoft account, written while the list is shown.
    const sent = Date.now() - 1000;
    const key = '72f988bf-86f1-41af-91ab-2d7cd011db47:alex@example.org';
    const observe = (through: number, at: number) => {
      const connection = new Database(join(profile, 'brief.db'), { fileMustExist: true });
      try {
        reconcileTeamsReadPositions(connection as unknown as Db, {
          accountKey: key,
          selected: ['dm'],
          observedAt: at,
          now: Date.now,
          current: () => true,
          flags: [],
          positions: new Map([['dm', { id: 'dm', through, latest: sent }]]),
        });
      } finally {
        connection.close();
      }
    };
    const db = new Database(join(profile, 'brief.db'), { fileMustExist: true });
    try {
      db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
        key,
        'alex@example.org',
        key.split(':')[0],
      );
      db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(key);
      new TeamsStore(db as unknown as Db, key).commit({
        accountKey: key,
        stream: 'inbox',
        previous: null,
        next: '1',
        conversations: [
          { kind: 'direct', id: 'dm', name: 'Mina Torres' },
          { kind: 'channel', teamId: 'work', id: 'general', name: 'General' },
        ],
        messages: [
          {
            id: String(sent),
            conversation: 'dm',
            author: 'mina',
            body: 'Can we meet at three?',
            sentAt: sent,
            revision: 1,
            parent: null,
            deleted: false,
            mentions: [],
            files: [],
            reactions: [],
          },
          // An ordinary channel post: no mention and no part in its discussion, so it is not in Inbox.
          {
            id: 'plain',
            conversation: 'general',
            author: 'mina',
            body: 'Lunch is in the kitchen.',
            sentAt: Date.now(),
            revision: 1,
            parent: null,
            deleted: false,
            mentions: [],
            files: [],
            reactions: [],
          },
        ],
      });
    } finally {
      db.close();
    }
    await refreshInbox(page);
    const teamsRow = rows.filter({ hasText: 'Can we meet at three?' });
    await expect(teamsRow).toHaveCount(1);
    const unreadTeams = () =>
      page.evaluate(
        async () =>
          (await window.brief.listInboxConversations({ source: 'teams', mode: 'standard', unread: true, limit: 25 }))
            .rows.length,
      );
    await expect(teamsRow).not.toHaveAttribute('data-unread', 'true');
    observe(sent - 1, sent + 1);
    await refreshInbox(page);
    await expect(teamsRow).toHaveAttribute('data-unread', 'true');
    expect(await unreadTeams()).toBe(1);
    observe(sent, sent + 2);
    await refreshInbox(page);
    await expect(teamsRow).not.toHaveAttribute('data-unread', 'true');
    expect(await unreadTeams()).toBe(0);
    await expect(rows).toHaveCount(mail + 1);
    await expect(rows.filter({ hasText: 'Lunch is in the kitchen.' })).toHaveCount(0);
    // One list and one pager: no separate Teams section, and the list keeps its height.
    await expect(page.getByTestId('teams-inbox-list')).toHaveCount(0);
    await expect(page.getByTestId('page-label')).toHaveCount(1);
    expect((await list.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath('inbox-teams-rows.png') });
    // The shared reader opens the conversation; Teams gets no read marker.
    await teamsRow.click();
    const reader = page.locator('.conversation-source-reader');
    await expect(reader.getByText('Can we meet at three?')).toBeVisible();
    expect(new URL(page.url()).hash).toContain('record=');
    // The reader ends with the Teams conversation composer in its reply box, as a Slack conversation does.
    const box = reader.getByRole('region', { name: 'Reply box', exact: true });
    await expect(box).toBeAttached();
    const opener = reader.getByTestId('reader-reply-opener');
    if (await opener.isVisible()) await opener.click();
    await expect(box.getByRole('textbox', { name: /^Message / })).toBeVisible();
    // An untouched box saves no draft.
    expect(countRows(profile, "SELECT count(*) n FROM chat_drafts WHERE source='teams'")).toBe(0);
    expect(countRows(profile, 'SELECT count(*) n FROM teams_attempts')).toBe(0);
    // The Inbox source choice of Teams lists only the Teams conversation.
    const teamsOnly = await page.evaluate(
      async () => (await window.brief.listInboxConversations({ source: 'teams', limit: 25 })).rows.length,
    );
    expect(teamsOnly).toBe(1);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

/** Compact reader acceptance uses only owned fixture profiles and the browser-session fixture pages. */
import { addComposerLink } from './helpers/composerLink';
import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { readonlyCount, readonlySqlText } from './helpers/readonlySql';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { launchSlackFixtureForTest } from './helpers/platformLaunch';
import { openSettings } from './helpers/settings';
import { settledInboxFixtures, stableInboxRead } from './helpers/inbox';
import { closeEmailFixture } from './helpers/emailComposeFixture';
import { connectAppleFixture, waitForAppleCalendarPause } from './helpers/appleBrowserFixture';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, clearFixtureMailbox, defaultSixGmailMessages } from './helpers/gmailFixtureMail';
import { signInMicrosoft } from './helpers/outlookBrowserFixture';
import { SLACK_ACME, signInSlackFixture } from './helpers/slackBrowserFixture';
import { pairWhatsappFixture } from './helpers/whatsappSending';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import type { InboxSource } from '../src/shared/web/sourceInspection';
const sources: readonly InboxSource[] = ['gmail', 'outlook-mail', 'apple-mail', 'slack', 'whatsapp', 'imessage'];
const go = (page: Page, route: string) =>
  page.evaluate((next) => {
    location.hash = next;
  }, route);
/** Hovers one Inbox chat row and checks the floating toolbar (float-inbox-message-toolbar): it sits at the row's
 * right edge, half above the row's top edge (inside the row below a day label), with a frame, and the row keeps its
 * size and place. */
async function expectFloatingToolbar(page: Page, row: Locator, shot?: string, center = false) {
  // A row that is not already in place is centered, so hover() needs no scroll. Then wait until the virtual list stops
  // moving it. An opened message keeps its place: that place is under test.
  if (center) await row.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  else await row.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await expect
    .poll(async () => {
      const first = (await row.boundingBox())!.y;
      await page.waitForTimeout(100);
      return (await row.boundingBox())!.y - first;
    })
    .toBe(0);
  const before = (await row.boundingBox())!;
  // Point at the row where nothing covers it: hover() aims at the centre and scrolls first when a tall row's centre is
  // out of view, and the reply box lies over the bottom of the history.
  let point: { x: number; y: number } | null = null;
  await expect
    .poll(
      async () =>
        (point = await row.evaluate((node) => {
          const bounds = node.getBoundingClientRect();
          for (let y = bounds.top + 10; y < bounds.bottom; y += 10) {
            const x = bounds.left + bounds.width / 2;
            if (node.contains(document.elementFromPoint(x, y))) return { x, y };
          }
          return null;
        })),
      { message: 'a visible point inside the row' },
    )
    .not.toBeNull();
  await page.mouse.move(point!.x, point!.y);
  const actions = row.locator('.chat-message__content > .chat-message-actions');
  await expect(actions).toHaveCSS('opacity', '1');
  await expect(actions).toHaveCSS('position', 'absolute');
  // Compare at this display scale. Chromium snaps CSS borders to physical pixels.
  const onePixelBorder = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;border-top:1px solid';
    document.body.append(probe);
    const width = getComputedStyle(probe).borderTopWidth;
    probe.remove();
    return width;
  });
  await expect(actions).toHaveCSS('border-top-width', onePixelBorder);
  const bar = (await actions.boundingBox())!;
  const box = (await row.boundingBox())!;
  // Below a day label, or at the history's top edge, the toolbar stays inside the row; elsewhere it rises by half.
  const inside = await row.evaluate((node, half) => {
    const list = node.closest('.inbox-history-list')!;
    return (
      !!node.previousElementSibling?.matches('.reader-chat-day') ||
      node.getBoundingClientRect().top - list.getBoundingClientRect().top < half
    );
  }, bar.height / 2);
  expect(box, 'the reveal moves no row').toEqual(before);
  expect(Math.abs(box.x + box.width - (bar.x + bar.width)), 'right edge').toBeLessThanOrEqual(1);
  if (inside) expect(bar.y, 'inside the row').toBeGreaterThanOrEqual(box.y - 1);
  else expect(Math.abs(bar.y + bar.height / 2 - box.y), 'half above the row top edge').toBeLessThanOrEqual(1);
  const listTop = await row.evaluate((node) => node.closest('.inbox-history-list')!.getBoundingClientRect().top);
  expect(bar.y, 'the history does not cut the toolbar').toBeGreaterThanOrEqual(listTop - 1);
  // The visual record. A clipped capture can drop the hover state, so capture the whole window.
  if (shot) await page.screenshot({ path: shot, animations: 'disabled' });
  const overflow = await row.evaluate((node) => {
    const list = node.closest('.inbox-history-list')!;
    return list.scrollWidth - list.clientWidth;
  });
  expect(overflow).toBe(0);
}
async function readingAnchor(page: Page) {
  return page
    .locator('.inbox-history-list')
    .first()
    .evaluate((scroller) => {
      const view = scroller.getBoundingClientRect();
      const row = [...scroller.querySelectorAll<HTMLElement>('[data-inbox-message], [data-inbox-email]')].find(
        (node) => {
          const box = node.getBoundingClientRect();
          return node.closest('.inbox-history-list') === scroller && box.bottom > view.top && box.top < view.bottom;
        },
      );
      return row
        ? {
            id: row.dataset.inboxMessage ?? row.dataset.inboxEmail,
            offset: row.getBoundingClientRect().top - view.top,
            end: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 2,
            top: scroller.scrollTop,
            max: scroller.scrollHeight - scroller.clientHeight,
          }
        : null;
    });
}
test('all six Inbox sources keep the reader and source composers through disclosure and width changes', async ({}, info) => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, { appleMail: true, imessage: true, afterAppleUpgrade: true });
  const app = await launchSlackFixtureForTest({
    profileDir: profile,
    fixtureEnv: {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
      BRIEF_APPLE_MAIL_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_WHATSAPP_FIXTURE: '1',
    },
  });
  // Stock Electron on macOS and Linux: the fixture sign-ins drive main through it.
  const fixtureApp = app as ElectronApplication;
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  try {
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Each provider signs in through its visible fixture sign-in window.
    await connectGoogleFixture(app, page, profile);
    if (process.platform === 'darwin') {
      const apple = await connectAppleFixture(app, page, profile);
      expect(apple.status, apple.error).toBe('connected');
      await waitForAppleCalendarPause(page);
      await page.evaluate(() => window.brief.connectConnector('imessage'));
    }
    await openSettings(page, 'microsoft');
    await page.getByTestId('add-microsoft').click();
    await signInMicrosoft(app, profile);
    await openSettings(page, 'slack');
    await signInSlackFixture(fixtureApp, profile, SLACK_ACME, () => page.getByTestId('add-slack-workspace').click());
    // #general is suggested; #random is chosen too.
    await page.getByTestId('slack-picker-C1002').check({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    await openSettings(page, 'whatsapp');
    await pairWhatsappFixture(fixtureApp, profile, () => page.getByTestId('add-whatsapp-account').click());
    await settledInboxFixtures(page, ['gmail', 'outlook-mail', 'slack', 'whatsapp']).catch(async (error: unknown) => {
      console.error(
        'Fixture readiness',
        await page.evaluate(async () => ({
          summaries: await window.brief.inspectionSummaries(),
          sync: await window.brief.listSourceSyncStatus(),
        })),
      );
      throw error;
    });
    await test.step('a Slack direct message keeps its avatar inset and body close to its sender', async () => {
      const rows = await stableInboxRead(() =>
        page.evaluate(() => window.brief.listInboxConversations({ source: 'slack', limit: 50 })),
      );
      // Ana's direct message in the fixture workspace Acme.
      const direct = rows.rows.find((row) => row.conversation.identity.id === 'D1001');
      expect(direct).toBeDefined();
      await go(page, `/inbox?source=slack&mode=standard&record=${encodeURIComponent(direct!.targetId)}`);
      const message = page.locator('.inbox-history-list [data-chat-record]').filter({ hasText: 'Lunch?' }).first();
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(message).toBeVisible();
        const { inset, gap, overflow } = await message.evaluate((element) => {
          const avatar = element.querySelector('.chat-message__avatar .avatar')!.getBoundingClientRect();
          const header = element.querySelector('.chat-message__content > header')!.getBoundingClientRect();
          const body = element.querySelector('.chat-message__bubble')!.getBoundingClientRect();
          const list = element.closest('.inbox-history-list')!;
          return {
            inset: avatar.left - list.getBoundingClientRect().left,
            gap: body.top - header.bottom,
            overflow: list.scrollWidth - list.clientWidth,
          };
        });
        expect.soft(inset, `avatar inset at ${width}px`).toBeGreaterThanOrEqual(12);
        expect.soft(gap, `sender to body gap at ${width}px`).toBeLessThanOrEqual(4);
        expect(overflow).toBe(0);
        await expectFloatingToolbar(page, message, info.outputPath(`floating-toolbar-slack-${width}.png`));
      }
      const more = message.getByRole('button', { name: 'Show more', exact: true });
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await page.setViewportSize({ width: 1440, height: 900 });
    });
    await test.step('the outgoing WhatsApp reply shows the same floating toolbar as an incoming message', async () => {
      // The user's reply "Yes, 8pm" (ANA2) in Ana's chat of the fixture WhatsApp Web.
      const outgoingId = () =>
        readonlySqlText(
          join(profile, 'brief.db'),
          "SELECT record_id FROM whatsapp_messages WHERE message_id LIKE '%ANA2'",
        );
      await expect.poll(outgoingId).not.toBe('');
      const id = outgoingId();
      await go(page, `/inbox/sent?source=whatsapp&record=${encodeURIComponent(id)}`);
      const reader = page.getByTestId('conversation-reader-frame');
      const reply = reader.locator(`[data-chat-record="${id}"].chat-message--outgoing`);
      const bubble = reply.locator('.chat-message__bubble');
      const actions = reply.getByRole('group', { name: 'Message actions', includeHidden: true });
      const more = actions.getByRole('button', { name: 'Show more' });
      await expect(bubble).toBeVisible();
      const box = await bubble.boundingBox();
      await expectFloatingToolbar(page, reply, info.outputPath('floating-toolbar-whatsapp-outgoing-1440.png'));
      expect(await bubble.boundingBox()).toEqual(box);
      await expect(more).toHaveCSS('width', '32px');
      await expect(more).toHaveCSS('height', '32px');
      await expect(more.locator('.brief-icon')).toHaveCSS('font-size', '16px');
      const timestamp = (await reply.locator('.chat-message__time').boundingBox())!;
      expect(timestamp.y).toBeGreaterThanOrEqual(box!.y + box!.height - 1);

      await page.mouse.move(0, 0);
      const history = reader.locator('.inbox-history-list').first();
      const scrollTop = () => history.evaluate((list) => list.scrollTop);
      const top = await scrollTop();
      await more.focus();
      await expect(actions).toHaveCSS('opacity', '1');
      // Focus on a button with a cut top does not scroll the history (a scroll would re-render the row).
      expect(await scrollTop()).toBe(top);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menu')).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(actions).toHaveCSS('opacity', '1');
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await page.setViewportSize({ width: 900, height: 850 });
      await expectFloatingToolbar(page, reply, info.outputPath('floating-toolbar-whatsapp-outgoing-900.png'), true);
      await page.setViewportSize({ width: 1440, height: 900 });
    });
    const outcomes: string[] = [];
    for (const source of sources)
      await test.step(source, async () => {
        const rows = await stableInboxRead(() =>
          page.evaluate((value) => window.brief.listInboxConversations({ source: value, limit: 50 }), source),
        );
        expect(rows.rows.length, `${source} held fixture conversations`).toBeGreaterThan(0);
        const selected = [...rows.rows].sort((left, right) => right.messageCount - left.messageCount)[0]!;
        await go(page, `/inbox?source=${source}&record=${encodeURIComponent(selected.targetId)}`);
        const frame = page.getByTestId('conversation-reader-frame');
        // A thread reply target opens the Thread, which covers the conversation history (#279): use the list in view.
        const shownHistory = frame.locator('.inbox-history-list:visible').first();
        await expect(frame.locator('.reader-pane-title')).not.toHaveText('Loading conversation…');
        await expect(shownHistory).toBeVisible();
        if (source === 'gmail') {
          const status = page.getByTestId('inbox-sources');
          await status.focus();
          await page.keyboard.press('Enter');
          await expect(page.getByTestId('inbox-check-card')).toBeVisible();
          await expect(
            page.getByTestId('inbox-check-card').getByRole('button', { name: /Refresh Inbox/ }),
          ).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.getByTestId('inbox-check-card')).toBeHidden();
          await page.mouse.move(0, 0);
          await status.hover();
          await expect(page.getByTestId('inbox-check-card')).toBeVisible();
          await page.mouse.move(0, 0);
          await expect(page.getByTestId('inbox-check-card')).toBeHidden();
        }
        const backToChannel = frame.getByRole('button', { name: /^Back to / });
        if (await backToChannel.isVisible()) await backToChannel.click();
        const original = await frame.elementHandle();
        const history = await shownHistory.elementHandle();
        const list = await page.locator('.brief-inbox__list-pane').elementHandle();
        const opener = frame.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true });
        const isMail = ['gmail', 'outlook-mail', 'apple-mail'].includes(source);
        const senderSpacing = async () => {
          const chatMessage = shownHistory
            .locator('.chat-message--incoming:not(.chat-message--middle, .chat-message--last)')
            .first();
          const header = isMail
            ? frame.locator('.reader-mail-envelope')
            : chatMessage.locator('.chat-message__content > header');
          const body = isMail
            ? frame.locator(`[data-inbox-email="${selected.targetId}"] .mail-reader__body > *`).first()
            : chatMessage.locator('.chat-message__bubble');
          await expect(header).toBeVisible();
          const envelope = (await header.boundingBox())!;
          const content = (await body.boundingBox())!;
          const gap = content.y - (envelope.y + envelope.height);
          if (isMail) expect(Math.abs(gap - 6)).toBeLessThanOrEqual(1);
          else expect(gap).toBeLessThanOrEqual(4);
        };
        await senderSpacing();
        // Apple Mail composition is native to macOS (as in gmail-compose.spec.ts); Windows holds a retained offline fixture.
        const appleMailUnavailable = source === 'apple-mail' && process.platform === 'win32';
        if (isMail) {
          await expect(frame.locator('.reader-mail-envelope')).toBeVisible();
          const email = frame.locator(`[data-inbox-email="${selected.targetId}"]`);
          await expect(email.locator('.inbox-email__header')).toHaveCount(0);
          await expect(frame.locator('.reader-pane-mail-actions [aria-label="Message actions"]')).toBeVisible();
          await expect(frame.locator('.inbox-email')).toHaveCount(1);
          const body = await email.locator('.content-inspector').elementHandle();
          const show = frame.getByRole('button', { name: /^Show \d+ (earlier|later|other) messages?$/ });
          if (await show.count()) {
            const strip = frame.locator('.reader-mail-history-strip');
            await expect.poll(async () => (await strip.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(50);
            await show.click();
            await expect(
              frame.getByRole('button', { name: /^Hide \d+ (earlier|later|other) messages?$/ }),
            ).toBeVisible();
            expect(await body!.evaluate((node) => node.isConnected)).toBe(true);
            await frame.getByRole('button', { name: /^Hide \d+ (earlier|later|other) messages?$/ }).click();
            await expect(frame.locator('.inbox-email')).toHaveCount(1);
            expect(await body!.evaluate((node) => node.isConnected)).toBe(true);
          }
          await expect
            .poll(() => email.locator('.mail-reader__body').evaluate((node) => getComputedStyle(node).paddingTop))
            .toBe('0px');
        } else await expect(frame.locator('.reader-mail-envelope')).toHaveCount(0);
        if (appleMailUnavailable) {
          await expect(opener).toHaveCount(0);
          await expect(frame.locator('.reader-reply-unavailable')).toBeVisible();
        } else if (!isMail) {
          await expect(
            frame.locator('.chat-composer textarea:visible, .chat-composer [contenteditable=true]:visible'),
          ).toBeVisible();
          await expect(frame.getByRole('button', { name: 'Collapse reply' })).toBeHidden();
        } else {
          await expect(opener).toBeVisible();
          const editor = page.getByTestId('reader-reply-editor');
          await opener.focus();
          await page.keyboard.press('Enter');
          await expect(editor).toBeVisible();
          const paneBox = (await frame.boundingBox())!;
          await expect
            .poll(async () => {
              const tray = (await frame.locator('.reader-reply-tray').boundingBox())!;
              return tray.y + tray.height;
            })
            .toBeLessThanOrEqual(paneBox.y + paneBox.height + 1);
          const child = await editor.locator('.mail-composer').elementHandle();
          await page.getByRole('button', { name: 'Collapse reply', exact: true }).click();
          await expect(editor).toBeHidden();
          await expect(opener).toBeFocused();
          expect(await child?.evaluate((node) => node.isConnected)).toBe(true);
          await page.screenshot({
            path: info.outputPath(`${source}-split-collapsed-light-1440x900.png`),
            animations: 'disabled',
          });
        }
        await page.screenshot({
          path: info.outputPath(`${source}-split-collapsed-light-1440x900.png`),
          animations: 'disabled',
        });
        if (source === 'slack' || source === 'whatsapp') {
          await shownHistory.hover();
          await page.mouse.wheel(0, -400);
          await shownHistory.evaluate(
            (scroller) =>
              new Promise<void>((resolve) => {
                let previous = scroller.scrollTop;
                let stable = 0;
                function sample() {
                  stable = scroller.scrollTop === previous ? stable + 1 : 0;
                  previous = scroller.scrollTop;
                  if (stable >= 8) resolve();
                  else requestAnimationFrame(sample);
                }
                requestAnimationFrame(sample);
              }),
          );
        }
        const draftCount = () =>
          readonlyCount(
            join(profile, 'brief.db'),
            'SELECT (SELECT count(*) FROM email_compose_drafts) + (SELECT count(*) FROM chat_drafts) n',
          );
        const untouched = draftCount();
        const rowList = page.locator('.brief-inbox__list:visible').first();
        // The list follows new rows while it is at its top (InboxPage), and opening a conversation updates its rows.
        // A scroll set before that update lands is undone, so set it until it holds for 8 frames.
        const listTop = await rowList.evaluate(
          (node) =>
            new Promise<number>((resolve) => {
              let stable = 0,
                frames = 0;
              const tick = () => {
                if (node.scrollTop !== Math.min(120, node.scrollHeight - node.clientHeight)) {
                  node.scrollTop = 120;
                  stable = 0;
                } else stable += 1;
                if (stable >= 8 || ++frames > 120) resolve(node.scrollTop);
                else requestAnimationFrame(tick);
              };
              node.scrollTop = 120;
              requestAnimationFrame(tick);
            }),
        );
        const anchor = await readingAnchor(page);
        await frame.getByRole('button', { name: 'Expand reader', exact: true }).click();
        await expect(page.locator('.brief-inbox__list-pane')).toBeHidden();
        if (!isMail) {
          const reader = frame.locator('.inbox-conversation-reader');
          await expect
            .poll(async () => (await frame.boundingBox())!.width - (await reader.boundingBox())!.width)
            .toBeLessThan(4);
          await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(900);
        }
        expect(await original!.evaluate((node) => node.isConnected)).toBe(true);
        expect(await history!.evaluate((node) => node.isConnected)).toBe(true);
        expect(await list!.evaluate((node) => node.isConnected)).toBe(true);
        if (anchor && !anchor.end)
          await expect
            .poll(async () => {
              const after = await readingAnchor(page);
              if (after?.id !== anchor.id) return null;
              const ideal = after.top + after.offset - anchor.offset;
              const reachable = Math.min(after.max, Math.max(0, ideal));
              return Math.abs(after.top - reachable);
            })
            .toBeLessThanOrEqual(2);
        await page.screenshot({
          path: info.outputPath(`${source}-expanded-light-1440x900.png`),
          animations: 'disabled',
        });
        await frame.getByRole('button', { name: 'Restore split view', exact: true }).focus();
        await page.keyboard.press('Escape');
        await expect(page.locator('.brief-inbox__list-pane')).toBeVisible();
        await expect.poll(() => rowList.evaluate((node) => node.scrollTop)).toBe(listTop);
        for (const width of [899, 900, 901]) {
          await page.setViewportSize({ width, height: 900 });
          await expect(frame.getByRole('button', { name: 'Expand reader', exact: true })).toHaveCount(
            width > 900 ? 1 : 0,
          );
          expect(await history!.evaluate((node) => node.isConnected)).toBe(true);
          if (width === 900) await senderSpacing();
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        expect(draftCount()).toBe(untouched);
        if (!appleMailUnavailable) {
          if (isMail) {
            await opener.click();
            await page.getByRole('button', { name: 'Formatting and sender options' }).click();
          }
          const text = `Retained ${source} reply`;
          const field = isMail
            ? page.locator('.mail-composer [contenteditable="true"]').first()
            : page.locator('.chat-composer textarea:visible, .chat-composer [contenteditable=true]:visible');
          await field.click();
          await page.keyboard.insertText(text);
          if (isMail || source === 'slack')
            await addComposerLink(
              page,
              page.locator(isMail ? '.mail-composer' : '.chat-composer'),
              field,
              'Retained',
              isMail,
            );
          if (isMail) await page.getByRole('button', { name: 'Formatting and sender options' }).click();
          await expect.poll(draftCount, { timeout: 20_000 }).toBeGreaterThan(untouched);
          if (isMail) await page.getByRole('button', { name: 'Collapse reply', exact: true }).click();
          if (isMail) await expect(opener).toBeVisible();
          if (isMail) await opener.click();
          if (isMail || source === 'slack' || source === 'whatsapp') await expect(field).toContainText(text);
          else await expect(field).toHaveValue(text);
          await page.screenshot({
            path: info.outputPath(`${source}-split-open-light-1440x900.png`),
            animations: 'disabled',
          });
          if (isMail) await page.getByRole('button', { name: 'Collapse reply', exact: true }).click();
        }
        await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
        await page.evaluate(() => {
          localStorage.setItem('brief.appearance', 'system');
          window.dispatchEvent(new Event('brief:appearance-change'));
        });
        await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
        await page.screenshot({ path: info.outputPath(`${source}-split-dark-1440x900.png`), animations: 'disabled' });
        await frame.getByRole('button', { name: 'Expand reader', exact: true }).click();
        await page.screenshot({
          path: info.outputPath(`${source}-expanded-dark-1440x900.png`),
          animations: 'disabled',
        });
        await frame.getByRole('button', { name: 'Restore split view', exact: true }).click();
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
        await expect(frame.getByTestId('inbox-close-reader')).toBeVisible();
        if (!appleMailUnavailable) {
          if (isMail) await opener.click();
          await expect
            .poll(async () => {
              const tray = await frame.locator('.reader-reply-tray').boundingBox();
              const pane = await frame.boundingBox();
              return !!tray && !!pane && tray.y + tray.height <= pane.y + pane.height + 1;
            })
            .toBe(true);
          if (isMail) await page.getByRole('button', { name: 'Collapse reply', exact: true }).click();
        }
        expect(await history!.evaluate((node) => node.isConnected)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${source}-zoom-200.png`), animations: 'disabled' });
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
        await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
        // Every chat source floats the same toolbar (float-inbox-message-toolbar).
        if (source === 'slack' || source === 'whatsapp' || source === 'imessage') {
          await page.setViewportSize({ width: 1440, height: 900 });
          // The message under the middle of the visible history, once the history stops moving. The virtual list
          // renders more rows than it shows and replaces row elements as it renders, so find one by a hit test and
          // address it by its record. Scrolling a long history would make the list re-estimate and move it again.
          const shape = () => shownHistory.evaluate((list) => `${list.scrollTop}:${list.scrollHeight}`);
          await expect
            .poll(async () => {
              const first = await shape();
              await page.waitForTimeout(300);
              return (await shape()) === first;
            })
            .toBe(true);
          const id = await shownHistory.evaluate((list) => {
            const view = list.getBoundingClientRect();
            for (const share of [0.5, 0.4, 0.6, 0.3, 0.7]) {
              const hit = document.elementFromPoint(view.left + view.width / 2, view.top + view.height * share);
              const row = hit?.closest('.chat-message--inline-actions:not(.chat-message--compact-reply)');
              if (row && list.contains(row)) return row.getAttribute('data-chat-record');
            }
            return null;
          });
          expect(id, `${source} has a chat message in view`).not.toBeNull();
          const row = shownHistory.locator(`[data-chat-record="${id}"]`);
          await expectFloatingToolbar(page, row, info.outputPath(`floating-toolbar-${source}-middle.png`));
        }
        outcomes.push(
          `${source}: header, stable reader/history/list, width, disclosure=${appleMailUnavailable ? 'unavailable footer' : 'mounted source editor'}; ${process.platform === 'win32' && ['apple-mail', 'imessage'].includes(source) ? 'retained offline fixture; native unavailable' : 'fixture transport'}`,
        );
        await frame.getByTestId('inbox-close-reader').click();
      });
    expect(outcomes).toHaveLength(6);
    await info.attach('six-source-outcomes', { body: outcomes.join('\n'), contentType: 'text/plain' });
    // Last, because it scrolls a reader and opens a menu by pointer: the source steps above expect untouched state.
    await test.step('a pointer at the top edge of the history sees the whole toolbar and opens Show more', async () => {
      const id = readonlySqlText(
        join(profile, 'brief.db'),
        "SELECT record_id FROM whatsapp_messages WHERE message_id LIKE '%ANA2'",
      );
      await go(page, `/inbox/sent?source=whatsapp&record=${encodeURIComponent(id)}`);
      const reader = page.getByTestId('conversation-reader-frame');
      const reply = reader.locator(`[data-chat-record="${id}"].chat-message--outgoing`);
      const bubble = reply.locator('.chat-message__bubble');
      const actions = reply.getByRole('group', { name: 'Message actions', includeHidden: true });
      const more = actions.getByRole('button', { name: 'Show more' });
      const history = reader.locator('.inbox-history-list').first();
      await expect(bubble).toBeVisible();
      // The row's top edge is at the history's top edge, where a raised toolbar would be cut in half.
      await history.evaluate((list, rowId) => {
        const node = list.querySelector<HTMLElement>(`[data-chat-record="${rowId}"]`)!;
        list.scrollTop += node.getBoundingClientRect().top - list.getBoundingClientRect().top;
      }, id);
      await bubble.hover();
      await expect(actions).toHaveCSS('opacity', '1');
      expect((await actions.boundingBox())!.y, 'the toolbar is whole').toBeGreaterThanOrEqual(
        (await history.boundingBox())!.y - 1,
      );
      const top = await history.evaluate((list) => list.scrollTop);
      await more.click();
      await expect(page.getByRole('menu')).toBeVisible();
      expect(await history.evaluate((list) => list.scrollTop)).toBe(top);
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
    });
  } catch (error: unknown) {
    await page.screenshot({ path: info.outputPath('failure.png') }).catch(() => {});
    throw error;
  } finally {
    await closeEmailFixture({ app, page });
    owned.cleanup();
  }
});

// Value: protects=the compact mail header order and offsets (compact-inbox-density-and-controls D9; inbox-conversations
// "Mail and chat use compact source-specific headers", scenarios "Compact mail history", "Envelope and body offset" and
// "Disclosure does not load bodies") and the closed reply opener (6.3); fails_when=the history disclosure leaves its
// place between the subject and the envelope, opens expanded or loads another body, the body moves off its 6 px offset
// or past the 640 px measure, or the opener's first-name label creates a draft; why_new=7.2
test('mail header: history disclosure above the envelope, body 6 px below it, and a reply opener that creates no draft', async ({}, info) => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const app = await launchStockElectron(profile, { BRIEF_GMAIL_FIXTURE: '1' });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  try {
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    // The mailbox holds the removed gog fixture's default six only.
    await connectGoogleFixture(app, page, profile, undefined, {
      beforeSignIn: async () => {
        await clearFixtureMailbox(app);
        await addGmailMessages(app, defaultSixGmailMessages());
      },
    });
    await settledInboxFixtures(page, ['gmail']);
    const rows = await stableInboxRead(() =>
      page.evaluate(() => window.brief.listInboxConversations({ source: 'gmail', limit: 50 })),
    );
    // The fixture's longest thread ("Q3 launch sync": Anna's mail and the user's reply).
    const selected = [...rows.rows].sort((left, right) => right.messageCount - left.messageCount)[0]!;
    expect(selected.messageCount, 'a Gmail thread with other held messages').toBeGreaterThan(1);
    await go(page, `/inbox?source=gmail&mode=standard&record=${encodeURIComponent(selected.targetId)}`);
    const frame = page.getByTestId('conversation-reader-frame');
    await expect(frame.locator('.reader-pane-title')).not.toHaveText('Loading conversation…');
    const email = frame.locator(`[data-inbox-email="${selected.targetId}"]`);
    // The selected message's body: its first block below the envelope (plain text or the HTML view).
    const body = email.locator('.mail-reader__body > *').first();
    await expect(body).toBeVisible();

    await test.step('History disclosure above the envelope', async () => {
      const toggle = frame.getByTestId('reader-mail-history').locator('[data-mail-history-toggle]');
      await expect(toggle).toHaveCount(1);
      await expect(toggle).toHaveAccessibleName(/^Show \d+ (earlier|later|other) messages?$/);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      const box = async (locator: Locator) => (await locator.boundingBox())!;
      const source = await box(frame.locator('.reader-pane-source-line'));
      const title = await box(frame.locator('.reader-pane-title-line'));
      const history = await box(frame.getByTestId('reader-mail-history'));
      const envelope = await box(frame.getByTestId('reader-mail-envelope'));
      // Source line, subject line, history, rule, envelope: top to bottom.
      expect(source.y + source.height).toBeLessThanOrEqual(title.y + 1);
      expect(title.y + title.height).toBeLessThanOrEqual(history.y + 1);
      expect(history.y + history.height).toBeLessThanOrEqual(envelope.y + 1);
      // Show discloses the other messages without loading their bodies; Hide collapses them again.
      await expect(frame.locator('.mail-reader__body')).toHaveCount(1);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(toggle).toHaveAccessibleName(/^Hide \d+ (earlier|later|other) messages?$/);
      await expect(frame.locator('.inbox-email')).toHaveCount(selected.messageCount);
      await expect(frame.locator('.mail-reader__body')).toHaveCount(1);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(frame.locator('.inbox-email')).toHaveCount(1);
    });

    await test.step('Body starts 6 px below the envelope', async () => {
      // The selected message's body, here Anna's HTML mail in the original view, starts 6 px below the envelope.
      const envelope = (await frame.getByTestId('reader-mail-envelope').boundingBox())!;
      const text = (await body.boundingBox())!;
      expect(Math.abs(text.y - (envelope.y + envelope.height) - 6)).toBeLessThanOrEqual(2);
      await page.screenshot({ path: info.outputPath('mail-header-1440x900.png'), animations: 'disabled' });
      // A plain-text message (the user's "Re: Q3 launch sync", text only; inbox-conversations "Envelope and body
      // offset"): its body also starts 6 px below the envelope and keeps a 640 px measure in the split reader.
      const plain = {
        targetId: readonlySqlText(
          join(profile, 'brief.db'),
          "SELECT record_id FROM gmail_messages WHERE title='Re: Q3 launch sync'",
        ),
      };
      expect(plain.targetId).not.toBe('');
      const plainBody = frame.locator(
        `[data-inbox-email="${plain.targetId}"] .mail-reader__body > .content-detail__body`,
      );
      await go(page, `/inbox?source=gmail&mode=standard&record=${encodeURIComponent(plain.targetId)}`);
      await expect(plainBody).toBeVisible();
      const plainBox = (await plainBody.boundingBox())!;
      const plainEnvelope = (await frame.getByTestId('reader-mail-envelope').boundingBox())!;
      expect(plainBox.width).toBeLessThanOrEqual(642);
      expect(Math.abs(plainBox.y - (plainEnvelope.y + plainEnvelope.height) - 6)).toBeLessThanOrEqual(2);
    });

    await test.step('Reply opener does not create a draft', async () => {
      const drafts = () =>
        readonlyCount(
          join(profile, 'brief.db'),
          'SELECT (SELECT count(*) FROM email_compose_drafts) + (SELECT count(*) FROM chat_drafts) n',
        );
      const before = drafts();
      const opener = frame.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true });
      await expect(opener).toBeVisible();
      await expect(opener).toHaveAccessibleName('Reply');
      await opener.hover();
      await opener.focus();
      await page.waitForTimeout(1_000);
      await expect(page.getByTestId('reader-reply-editor')).toBeHidden();
      expect(drafts()).toBe(before);
    });
  } catch (error: unknown) {
    await page.screenshot({ path: info.outputPath('mail-header-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
    owned.cleanup();
  }
});

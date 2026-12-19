/**
 * Reader source formatting (preserve-source-formatting 6.1) on an owned fixture profile. The spec adds one formatted
 * body to the fixture Slack web client and the fixture WhatsApp Web before their first import; the Messages fixture
 * adds its own in its `source-formatting` scenario. The stored text stays as the fixture wrote it; the reader converts
 * it by the body dialect of its source:
 * - Slack: a nested list and a 2-line code block, in the Inbox chat thread and in the Content record.
 * - Slack custom emoji (add-slack-custom-emoji-images 9.2): saved images in the body and on a reaction chip, in the
 *   Content record, in Chat and in the Inbox reader; copied text holds the codes; the view makes no web request.
 * - WhatsApp: bold text and a 2-item list.
 * - iMessage: 3 lines as typed, with no list and no heading.
 *
 * Apple Notes reads iCloud now (add-browser-session-sources task 17.10); its fixture page has no formatted note.
 */
import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { settledInboxFixtures } from './helpers/inbox';
import { readonlyRows } from './helpers/readonlySql';
import { FIXTURE_FORMATTED as IMESSAGE_TEXT } from '../src/connectors/imessage/fixture-core.mjs';
import { SLACK_ACME, signInSlackFixture, slackFixture } from './helpers/slackBrowserFixture';
import { ANA_PAGE, pairWhatsappFixture, whatsappFixture } from './helpers/whatsappSending';

/** A Slack body from Ana: a two-item list whose first item holds a nested list, and a 2-line code block. */
const SLACK_TEXT = 'Offsite plan:\n• Venue\n    ◦ Room A\n    ◦ Room B\n• Food\n```git pull\nnpm test```';
/** A Slack body from Ana with 2 custom emoji, an alias of a standard emoji, and a code the workspace does not list. */
const SLACK_EMOJI_TEXT = 'Nice :chef-kiss: :party-blob: :shipit-now: :unknown-one:';
/** A WhatsApp body from Ana: WhatsApp's bold and a two-item list. */
const WHATSAPP_TEXT = '*Saturday plan*\n- Bring snacks\n- Bring cash';

const apple = process.platform === 'darwin';
const go = (page: Page, route: string) =>
  page.evaluate((next) => {
    location.hash = next;
  }, route);
/** Lines as the reader shows them. */
const shownLines = async (viewer: Locator): Promise<string[]> =>
  (await viewer.innerText()).replace(/\n+$/, '').split('\n');

/** A Slack body: a two-item list whose first item holds a nested two-item list, and a code block with 2 lines. */
async function expectSlackShape(viewer: Locator): Promise<void> {
  await expect(viewer).toHaveAttribute('data-dialect', 'slack');
  await expect(viewer.locator('li')).toHaveCount(4);
  await expect(viewer.locator('li > ul > li')).toHaveText(['Room A', 'Room B']);
  await expect(viewer.locator('li:has(> ul)')).toHaveCount(1);
  await expect(viewer.locator('li:has(> ul)')).toContainText('Venue');
  await expect(viewer.locator('pre')).toHaveCount(1);
  const code = await viewer.locator('pre').evaluate((node) => node.textContent ?? '');
  expect(code.replace(/\n$/, '').split('\n')).toEqual(['git pull', 'npm test']);
  await expect(viewer).not.toContainText('```');
  await expect(viewer).not.toContainText('•');
}

/** A plain-text body: every stored line on its own line, as typed, with no Markdown structure. */
async function expectLiteral(viewer: Locator, stored: string): Promise<void> {
  await expect(viewer).toHaveAttribute('data-dialect', 'literal');
  await expect(viewer.locator('h1,h2,h3,h4,h5,h6,ol,ul,li,hr,table,pre,code,em,strong,mark')).toHaveCount(0);
  expect(await shownLines(viewer)).toEqual(stored.split('\n'));
}

test('reader panes show each source body with its source formatting', async ({}, testInfo) => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const brief = join(profile, 'brief.db');
  // Stock Electron, as slack.spec.ts and chat-threads.spec.ts: these fixtures need no TCC grant.
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      BRIEF_WHATSAPP_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      IMSG_STUB_SCENARIO: 'source-formatting',
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
    },
  });
  let page: Page | undefined;
  const capture = (name: string) => page!.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  /** The record id that `sql` returns first, once the import has written that record. */
  const record = async (sql: string, ...args: unknown[]): Promise<string> => {
    let id: string | undefined;
    await expect
      .poll(
        () => {
          id = readonlyRows<{ id: string }>(brief, sql, ...args)[0]?.id;
          return id;
        },
        { timeout: 60_000 },
      )
      .toBeTruthy();
    return id!;
  };
  try {
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    if (apple) await page.evaluate(() => window.brief.connectConnector('imessage'));
    // Slack: the user signs in to the fixture workspace Acme. The sign-in reads the catalog only, so Ana's formatted
    // direct message, added before Save, comes in with the first import.
    await openSettings(page, 'slack');
    await signInSlackFixture(app, profile, SLACK_ACME, () => page!.getByTestId('add-slack-workspace').click());
    const ts = (secondsAgo: number) => `${Math.floor(Date.now() / 1000) - secondsAgo}.000100`;
    await slackFixture(app).add(SLACK_ACME.team, 'D1001', { ts: ts(1800), user: 'U0002', text: SLACK_TEXT });
    // The workspace's custom emoji: a PNG, an animated GIF and an alias of a standard emoji.
    await app.evaluate(({}, team) => {
      const fixture = (
        globalThis as unknown as {
          __briefBrowserFixture: {
            slack: { addEmoji(team: string, name: string, value: 'png' | 'gif' | { alias: string }): void };
          };
        }
      ).__briefBrowserFixture.slack;
      fixture.addEmoji(team, 'chef-kiss', 'png');
      fixture.addEmoji(team, 'party-blob', 'gif');
      fixture.addEmoji(team, 'shipit-now', { alias: 'rocket' });
    }, SLACK_ACME.team);
    await slackFixture(app).add(SLACK_ACME.team, 'D1001', {
      ts: ts(1700),
      user: 'U0002',
      text: SLACK_EMOJI_TEXT,
      reactions: [
        { name: 'chef-kiss', users: ['U0002', 'U0001'], count: 2 },
        { name: 'tada', users: ['U0002'], count: 1 },
      ],
    } as Parameters<ReturnType<typeof slackFixture>['add']>[2]);
    await page.getByTestId('slack-picker-save').click({ timeout: 30_000 });
    // The WhatsApp pairing window holds every browser page, so it pauses a running import, and the paused Slack import
    // runs again only on a later check. Let Slack's first import end before the pairing starts.
    await settledInboxFixtures(page, ['slack']);
    // WhatsApp: Ana's formatted message is in her chat before the user links WhatsApp.
    await openSettings(page, 'whatsapp');
    await pairWhatsappFixture(app, profile, () => page!.getByTestId('add-whatsapp-account').click(), {
      beforePairing: () =>
        whatsappFixture(app).add(ANA_PAGE, {
          id: 'FMT1',
          at: Date.now() - 30 * 60_000,
          text: WHATSAPP_TEXT,
          senderName: 'Ana',
        }),
    });
    await settledInboxFixtures(page, ['slack', 'whatsapp']);
    if (apple)
      await expect
        .poll(
          () =>
            page!.evaluate(async () => {
              const rows = (await window.brief.inspectionSummaries()).filter(
                (s) => s.source === 'imessage' && s.count > 0,
              );
              return rows.every((s) => s.phase === 'complete') ? [...new Set(rows.map((s) => s.source))].sort() : [];
            }),
          { timeout: 60_000 },
        )
        .toEqual(['imessage']);

    // Slack: the same nested list and code block in the Inbox chat thread and in the Content record.
    const slack = await record('SELECT record_id id FROM slack_messages WHERE body=?', SLACK_TEXT);
    await go(page, `/inbox?source=slack&record=${encodeURIComponent(slack)}`);
    await expectSlackShape(
      page.locator(`[data-chat-record="${slack}"]`).getByTestId('content-body-md').locator('.markdown-viewer'),
    );
    await capture('slack-chat-thread');
    await go(page, `/content/${encodeURIComponent(slack)}`);
    await expect(page.getByTestId('slack-conversation')).toBeVisible();
    await expectSlackShape(page.getByTestId('content-body-md').locator('.markdown-viewer'));
    await capture('slack-content');

    // Slack custom emoji: the workspace's two images are saved in the background, then every pane shows them.
    await expect
      .poll(
        () =>
          readonlyRows<{ n: number }>(
            brief,
            "SELECT count(*) n FROM slack_emoji WHERE state='held' AND name IN ('chef-kiss','party-blob')",
          )[0]?.n,
        { timeout: 60_000 },
      )
      .toBe(2);
    const emoji = await record('SELECT record_id id FROM slack_messages WHERE body=?', SLACK_EMOJI_TEXT);
    const place = readonlyRows<{ account: string; conversation: string }>(
      brief,
      'SELECT account_id account, conversation_id conversation FROM slack_messages WHERE record_id=?',
      emoji,
    )[0]!;
    const requests: string[] = [];
    const onRequest = (request: { url(): string }) => requests.push(request.url());
    page.on('request', onRequest);
    /** Two saved images, the alias as its character, the unknown code as typed, and the two reaction chips. */
    const expectEmoji = async (viewer: Locator, chips: Locator): Promise<void> => {
      const images = viewer.locator('img.markdown-emoji');
      await expect(images).toHaveCount(2);
      expect(await images.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('alt')))).toEqual([
        ':chef-kiss:',
        ':party-blob:',
      ]);
      await expect
        .poll(() => images.evaluateAll((nodes) => nodes.map((node) => (node as HTMLImageElement).naturalWidth > 0)))
        .toEqual([true, true]);
      await expect(viewer).toContainText('🚀');
      await expect(viewer).toContainText(':unknown-one:');
      await expect(viewer).not.toContainText(':chef-kiss:');
      await expect(chips).toHaveCount(2);
      const chip = chips.nth(0).locator('img.reaction-emoji');
      await expect(chip).toHaveAttribute('alt', ':chef-kiss:');
      await expect.poll(() => chip.evaluate((node) => (node as HTMLImageElement).naturalWidth > 0)).toBe(true);
      await expect(chips.nth(0)).toContainText('2');
      await expect(chips.nth(1)).toContainText('🎉');
    };
    const expectReactionTooltip = async (chips: Locator): Promise<void> => {
      const first = chips.nth(0).getByRole('button');
      const second = chips.nth(1).getByRole('button');
      const tooltip = page.getByRole('tooltip');
      await expect(first).not.toContainText('You');
      await first.hover();
      await expect(tooltip).toHaveText('You and Ana');
      await page.keyboard.press('Escape');
      await expect(tooltip).toHaveCount(0);
      await first.focus();
      await page.keyboard.press('Tab');
      await expect(second).toBeFocused();
      await expect(tooltip).toHaveText('Ana');
      await page.keyboard.press('Escape');
      await expect(tooltip).toHaveCount(0);
    };
    await go(page, `/content/${encodeURIComponent(emoji)}`);
    await expect(page.getByTestId('slack-conversation')).toBeVisible();
    const contentViewer = page.getByTestId('content-body-md').locator('.markdown-viewer');
    const contentChips = page.getByTestId('slack-reactions').locator('li');
    await expectEmoji(contentViewer, contentChips);
    await expectReactionTooltip(contentChips);
    await capture('slack-emoji-content');
    // Copy gives the codes as typed: the image's alternative text is its code.
    const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText());
    try {
      await contentViewer.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await page.keyboard.press('ControlOrMeta+C');
      await expect
        .poll(async () => (await app.evaluate(({ clipboard }) => clipboard.readText())).trim())
        .toBe('Nice :chef-kiss: :party-blob: 🚀 :unknown-one:');
    } finally {
      await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore);
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
    }
    // Reduce motion: the animated emoji shows its first frame, made one time in main.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const still = contentViewer.locator('img.markdown-emoji').nth(1);
    await expect(still).toHaveAttribute('src', /\?still=1$/);
    await expect.poll(() => still.evaluate((node) => (node as HTMLImageElement).naturalWidth > 0)).toBe(true);
    await expect(contentViewer.locator('img.markdown-emoji').nth(0)).not.toHaveAttribute('src', /still/);
    await page.emulateMedia({ reducedMotion: null });
    // The Inbox reader and Chat show the same message through the Chat message view.
    const message = page.locator(`[data-chat-record="${emoji}"]`);
    await go(page, `/inbox?source=slack&record=${encodeURIComponent(emoji)}`);
    const messageChips = message.locator('.chat-reactions li');
    await expectEmoji(message.getByTestId('content-body-md').locator('.markdown-viewer'), messageChips);
    await expectReactionTooltip(messageChips);
    await test.step('Inbox reaction counts keep the ink color on hover in both themes', async () => {
      const chip = messageChips.first().getByRole('button');
      const count = chip.getByText('2', { exact: true });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'system');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', colorScheme);
        await page.mouse.move(0, 0);
        const ink = await count.evaluate((node) => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--brief-ink)';
          node.append(probe);
          const color = getComputedStyle(probe).color;
          probe.remove();
          return color;
        });
        await expect.soft(count).toHaveCSS('color', ink, { timeout: 1000 });
        await chip.hover();
        await expect.soft(count).toHaveCSS('color', ink, { timeout: 1000 });
      }
      await page.mouse.move(0, 0);
      await page.emulateMedia({ colorScheme: 'light' });
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    });
    await capture('slack-emoji-inbox');
    await go(
      page,
      `/chat/conversation/${encodeURIComponent(place.account)}/${encodeURIComponent(place.conversation)}?source=slack`,
    );
    await expectEmoji(message.getByTestId('content-body-md').locator('.markdown-viewer'), messageChips);
    await expectReactionTooltip(messageChips);
    await capture('slack-emoji-chat');
    page.off('request', onRequest);
    // Viewing made no web request: every image came from the profile through `brief-emoji:`.
    expect(requests.filter((url) => /^https?:/i.test(url))).toEqual([]);
    expect(requests.filter((url) => url.startsWith('brief-emoji:')).length).toBeGreaterThan(0);

    // WhatsApp: WhatsApp's bold and a two-item list.
    const whatsapp = await record('SELECT record_id id FROM whatsapp_messages WHERE body=?', WHATSAPP_TEXT);
    await go(page, `/content/${encodeURIComponent(whatsapp)}`);
    const whatsappViewer = page.getByTestId('content-body-md').locator('.markdown-viewer');
    await expect(whatsappViewer).toHaveAttribute('data-dialect', 'whatsapp');
    await expect(whatsappViewer.locator('strong')).toHaveText(['Saturday plan']);
    await expect(whatsappViewer.locator('ul > li')).toHaveText(['Bring snacks', 'Bring cash']);
    await expect(whatsappViewer).not.toContainText('*');
    await capture('whatsapp-content');

    if (apple) {
      // iMessage: three lines as typed, no list, no heading and no missing text.
      const imessage = await record('SELECT record_id id FROM imessage_messages WHERE body=?', IMESSAGE_TEXT);
      await go(page, `/content/${encodeURIComponent(imessage)}`);
      const imessageViewer = page.getByTestId('content-body-md').locator('.markdown-viewer');
      await expect(imessageViewer).toContainText('Put <your name> on the booking');
      await expectLiteral(imessageViewer, IMESSAGE_TEXT);
      await capture('imessage-content');
    }
  } catch (error) {
    if (page) await capture('reader-source-formatting-failure').catch(() => {});
    throw error;
  } finally {
    await app.close();
    owned.cleanup();
  }
});

/**
 * Reader source formatting (preserve-source-formatting 6.1) on an owned fixture profile. Each source fixture adds one
 * formatted body only in its `source-formatting` scenario (Slack, WhatsApp, iMessage) or store option (Apple Notes),
 * so no other spec's counts change. The stored text stays as the fixture wrote it; the reader converts it by the body
 * dialect of its source:
 * - Slack: a nested list and a 2-line code block, in the Inbox chat thread and in the Content record.
 * - Slack custom emoji (add-slack-custom-emoji-images 9.2): saved images in the body and on a reaction chip, in the
 *   Content record, in Chat and in the Inbox reader; copied text holds the codes; the view makes no web request.
 * - WhatsApp: bold text and a 2-item list.
 * - iMessage: 3 lines as typed, with no list and no heading.
 * - Apple Notes: one line per stored line.
 *
 * The Apple Notes fixture store is built in the owned profile before launch, at the path where the dev fixture
 * (BRIEF_APPLE_NOTES_FIXTURE=1) finds it, so that store holds the formatted note.
 */
import { test, expect, _electron as electron, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { settledInboxFixtures } from './helpers/inbox';
import { readonlyRows } from './helpers/readonlySql';
import {
  FIXTURE_EMOJI_TEXT as SLACK_EMOJI_TEXT,
  FIXTURE_FORMATTED as SLACK_TEXT,
} from '../src/connectors/slack/fixture-core.mjs';
import { FIXTURE_FORMATTED as WHATSAPP_TEXT } from '../src/connectors/whatsapp/fixture-core.mjs';
import { FIXTURE_FORMATTED as IMESSAGE_TEXT } from '../src/connectors/imessage/fixture-core.mjs';
import { FORMATTED_NOTE, makeSourceNoteStore } from '../src/connectors/apple-notes/source-fixtures';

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
  if (apple) {
    const folder = join(profile, 'fixtures', 'apple-notes');
    mkdirSync(folder, { recursive: true });
    makeSourceNoteStore(join(folder, 'NoteStore.sqlite'), { formattedNote: true }).close();
  }
  // Stock Electron, as slack.spec.ts and chat-threads.spec.ts: these fixtures need no TCC grant.
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_SCENARIO: 'source-formatting',
      BRIEF_WHATSAPP_FIXTURE: '1',
      WACLI_STUB_SCENARIO: 'source-formatting',
      WACLI_STUB_QR_MS: '100',
      BRIEF_IMESSAGE_FIXTURE: '1',
      IMSG_STUB_SCENARIO: 'source-formatting',
      BRIEF_APPLE_NOTES_FIXTURE: '1',
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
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
    if (apple)
      for (const source of ['imessage', 'apple-notes'] as const)
        await page.evaluate((value) => window.brief.connectConnector(value), source);
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    await settledInboxFixtures(page, ['slack', 'whatsapp']);
    if (apple)
      await expect
        .poll(
          () =>
            page!.evaluate(async () => {
              const rows = (await window.brief.inspectionSummaries()).filter(
                (s) => (s.source === 'imessage' || s.source === 'apple-notes') && s.count > 0,
              );
              return rows.every((s) => s.phase === 'complete') ? [...new Set(rows.map((s) => s.source))].sort() : [];
            }),
          { timeout: 60_000 },
        )
        .toEqual(['apple-notes', 'imessage']);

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
            "SELECT count(*) n FROM slack_emoji WHERE state='held' AND url IS NOT NULL",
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
      await expect(tooltip).toHaveText('You and anna');
      await page.keyboard.press('Escape');
      await expect(tooltip).toHaveCount(0);
      await first.focus();
      await page.keyboard.press('Tab');
      await expect(second).toBeFocused();
      await expect(tooltip).toHaveText('anna');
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

      // Apple Notes: one line per stored line.
      const note = await record('SELECT record_id id FROM apple_notes_notes WHERE title=?', FORMATTED_NOTE.title);
      const stored = readonlyRows<{ body: string }>(
        brief,
        'SELECT normalized_body body FROM apple_notes_notes WHERE record_id=?',
        note,
      )[0]!.body;
      expect(stored).toContain('# 2 bags\n* passport\n1) charger');
      await go(page, `/content/${encodeURIComponent(note)}`);
      const noteViewer = page.getByTestId('content-body-md').locator('.markdown-viewer');
      await expect(noteViewer).toContainText('==soon==');
      await expectLiteral(noteViewer, stored);
      await capture('apple-notes-content');
    }
  } catch (error) {
    if (page) await capture('reader-source-formatting-failure').catch(() => {});
    throw error;
  } finally {
    await app.close();
    owned.cleanup();
  }
});

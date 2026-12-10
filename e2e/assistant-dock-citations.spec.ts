/**
 * Citations in the Assistant dock (assistant-dock "Dock answers show citations as the Assistant page does", "A dock
 * citation opens the cited record beside the dock"). Held Gmail and Messages fixtures and one seeded chat: no model and
 * no provider.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { settledInboxFixtures } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';

test('dock citations show the shared pill and card, and open the cited record beside the dock', async () => {
  test.setTimeout(240_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  const now = String(Math.floor(Date.now() / 86400000) * 86400000);
  const env = {
    ...process.env,
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    IMSG_STUB_NOW: now,
  };
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    return page;
  };
  try {
    // Windows can read retained Messages but cannot connect to the native Messages store.
    if (process.platform === 'win32') await seedRetainedAppleFixtures(profile, { imessage: true, now: Number(now) });
    let page = await launch();
    const sources = process.platform === 'win32' ? (['gmail'] as const) : (['gmail', 'imessage'] as const);
    // Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six (browser session).
    await connectGmailDefaultSix(app!, page, profile);
    for (const source of sources.filter((s) => s !== 'gmail'))
      expect((await page.evaluate((s) => window.brief.connectConnector(s), source)).status).toBe('connected');
    await settledInboxFixtures(page, sources);
    const live = new Database(join(profile, 'brief.db'), { readonly: true });
    const selected: { source: string; recordId: string; accountId: string }[] = [];
    try {
      const im = live
        .prepare(
          'SELECT record_id recordId,account_id accountId FROM imessage_messages WHERE reply_to_guid IS NOT NULL LIMIT 1',
        )
        .get() as { recordId: string; accountId: string };
      const gm = live.prepare('SELECT record_id recordId,account_id accountId FROM gmail_messages LIMIT 1').get() as {
        recordId: string;
        accountId: string;
      };
      selected.push({ source: 'imessage', ...im }, { source: 'gmail', ...gm });
    } finally {
      live.close();
    }
    await app!.close();
    app = undefined;
    const db = new Database(join(profile, 'brief.db'));
    try {
      const at = Date.now();
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('reader','Reader',?,?,'answer')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('question','reader',NULL,0,'user','Read these threads','complete',?,?)",
      ).run(at, at);
      const answer = selected.map((row) => `From ${row.source} {{cite:content:${row.recordId}}}.`).join('\n\n');
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('answer','reader','question',1,'assistant',?,'complete',?,?)",
      ).run(answer, at, at);
      const entry = JSON.stringify({
        timestampMissing: true,
        threadId: null,
        bodyStatus: 'ok',
        deepLink: null,
        participants: [],
        metadataLines: [],
        topics: [],
      });
      const insert =
        db.prepare(`INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,sent_as)
        VALUES(?,'reader','answer',?,?,'work',?,0,?,?,'retrieval',?,'source',?,?,1,'whole')`);
      for (const [i, row] of selected.entries())
        insert.run(
          `copy-${i}`,
          row.recordId,
          row.source,
          `Frozen ${row.source} ${i}`,
          entry,
          `Frozen ${row.source} evidence`,
          at,
          row.accountId,
          row.recordId,
        );
    } finally {
      db.close();
    }
    page = await launch();
    await page.evaluate(() => {
      location.hash = '/inbox';
    });
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const dock = page.locator('#assistant-dock');
    const answer = dock.getByTestId('ask-answer-answer');
    await expect(answer).toBeVisible();
    const pills = answer.locator('a.citation-chip');
    await expect(pills).toHaveCount(2);
    const question = dock.getByRole('textbox', { name: 'Question for Assistant' });
    await question.fill('Keep this follow-up');

    await test.step('a pill in the dock has the shared pill style and its hover card', async () => {
      const style = await pills.first().evaluate((el) => {
        const computed = getComputedStyle(el);
        return { radius: parseFloat(computed.borderTopLeftRadius), border: computed.borderTopStyle };
      });
      expect(style.radius).toBeGreaterThan(8);
      expect(style.border).toBe('solid');
      // The dock keeps its own layout: the question stays a right-aligned bubble.
      const bubble = await dock.locator('.ask-question').evaluate((el) => {
        const box = el.getBoundingClientRect();
        const parent = el.closest('.assistant-transcript')!.getBoundingClientRect();
        return { right: parent.right - box.right, left: box.left - parent.left };
      });
      expect(bubble.left).toBeGreaterThan(bubble.right);
      await pills.first().hover();
      const card = page.getByTestId('citation-preview');
      await expect(card).toBeVisible();
      await expect(card.getByTestId('citation-preview-open')).toHaveText('Open thread →');
      await expect(pills.first()).toHaveAttribute('aria-expanded', 'true');
      // The card fits the window.
      const box = (await card.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(1440);
      await page.keyboard.press('Escape');
      await page.mouse.move(400, 500);
      await expect(card).toHaveCount(0);
    });

    await test.step('a click opens the cited message beside the dock, scrolled to it and highlighted', async () => {
      const reply = selected[0]!;
      await pills.first().click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/cited/reader?thread=copy-0');
      const target = page.locator(`[data-chat-record="${reply.recordId}"]`);
      await expect(target).toBeVisible();
      await expect(page.locator('.reader-target--flash')).toHaveCount(1);
      await expect(target).toBeInViewport();
      // The dock stays open on the same answer, with its draft.
      await expect(dock).toBeVisible();
      await expect(answer).toBeVisible();
      await expect(question).toHaveValue('Keep this follow-up');
      await expect(page.getByTestId('ask-page')).toHaveCount(0);
      // The highlight is temporary.
      await expect(page.locator('.reader-target--flash')).toHaveCount(0, { timeout: 6_000 });
      // The reader does not cover the dock.
      const reader = (await page.getByTestId('conversation-reader-frame').boundingBox())!;
      const dockBox = (await dock.boundingBox())!;
      expect(reader.x + reader.width).toBeLessThanOrEqual(dockBox.x + 1);
    });

    await test.step('the second inline citation opens the cited mail, and Close returns to Inbox', async () => {
      const mail = selected[1]!;
      await expect(dock.locator('.ask-answer__sources')).toHaveCount(0);
      await pills.nth(1).click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/cited/reader?thread=copy-1');
      await expect(page.locator(`[data-inbox-email="${mail.recordId}"]`)).toBeVisible();
      await expect(dock).toBeVisible();
      // Each citation extends the trail: Close goes back to the first citation, then to Inbox.
      await page.getByTestId('inbox-close-reader').click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/cited/reader?thread=copy-0');
      await page.getByTestId('inbox-close-reader').click();
      await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/inbox/);
      await expect(page.getByTestId('inbox-page')).toBeVisible();
      await expect(dock).toBeVisible();
      await expect(question).toHaveValue('Keep this follow-up');
    });

    await test.step('the dock border resizes the dock and its header, and the width survives a reload', async () => {
      const handle = dock.getByRole('separator', { name: 'Resize Assistant' });
      const title = page.locator('.assistant-dock-title');
      const widths = async () => [
        Math.round((await dock.boundingBox())!.width),
        Math.round((await title.boundingBox())!.width),
      ];
      expect(await widths()).toEqual([336, 336]);
      const hostUrl = await page.evaluate(() => location.hash);
      const box = (await handle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + 300);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 60, box.y + 300, { steps: 4 });
      await page.mouse.move(box.x + box.width / 2 - 120, box.y + 300, { steps: 4 });
      await page.mouse.up();
      expect(await widths()).toEqual([456, 456]);
      await expect(handle).toHaveAttribute('aria-valuenow', '456');
      // A resize changes no address and no draft.
      expect(await page.evaluate(() => location.hash)).toBe(hostUrl);
      await expect(question).toHaveValue('Keep this follow-up');
      // Past the limits the dock stops: 300 at least, and at most the smaller of 720 and 55% of the window.
      await page.mouse.move(1440 - 456, box.y + 300);
      await page.mouse.down();
      await page.mouse.move(100, box.y + 300, { steps: 6 });
      await page.mouse.up();
      expect(await widths()).toEqual([720, 720]);
      await handle.focus();
      await page.keyboard.press('Home');
      expect(await widths()).toEqual([300, 300]);
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      expect(await widths()).toEqual([332, 332]);
      await page.reload();
      await page.waitForFunction(() => !!window.brief);
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      await expect(dock).toBeVisible();
      expect(await widths()).toEqual([332, 332]);
      await handle.dblclick();
      expect(await widths()).toEqual([336, 336]);
      // At a compact width the dock takes the available width and has no handle.
      await page.setViewportSize({ width: 880, height: 900 });
      await expect(handle).toBeHidden();
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(handle).toBeVisible();
    });

    await test.step('the Assistant page keeps its own right pane', async () => {
      await page.evaluate(() => {
        location.hash = '/ask/reader';
      });
      const pageAnswer = page.getByTestId('ask-page').getByTestId('ask-answer-answer');
      await expect(pageAnswer).toBeVisible();
      await pageAnswer.locator('a.citation-chip').first().click();
      await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
      await expect.poll(() => page.evaluate(() => location.hash)).toContain('/ask/reader?thread=copy-0');
    });
  } finally {
    await app?.close();
    owner.cleanup();
  }
});

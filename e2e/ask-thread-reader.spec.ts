import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
/** Real reader IPC over five held fixture sources and persisted Ask evidence. */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectAppleMailFixture, connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { SLACK_ACME, slackAccountId } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import {
  chooseDefaultSlackCorpus,
  defaultSlackCorpus,
  SLACK_DEFAULT_CHOSEN,
} from './helpers/slackFixtureDefaultCorpus';
import { connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';
import { settledInboxFixtures, emailActions } from './helpers/inbox';
import type { InboxSource } from '../src/shared/web/inboxConversations';

test('supported-source Ask threads share Inbox geometry and preserve the mounted answer', async ({}, testInfo) => {
  test.setTimeout(480_000);
  const owner = createTestProfile();
  const profile = owner.profileDir;
  const now = String(Math.floor(Date.now() / 86400000) * 86400000);
  const env = {
    ...process.env,
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_APPLE_MAIL_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    BRIEF_SLACK_FIXTURE: '1',
    BRIEF_WHATSAPP_FIXTURE: '1',
    IMSG_STUB_NOW: now,
  };
  let app: ElectronApplication | Awaited<ReturnType<typeof launchServices>> | undefined;
  const launch = async (): Promise<Page> => {
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    return page;
  };
  const sources: InboxSource[] =
    process.platform === 'win32'
      ? ['slack', 'whatsapp', 'gmail']
      : ['slack', 'imessage', 'whatsapp', 'gmail', 'apple-mail'];
  type Selected = { source: InboxSource; recordId: string; accountId: string };
  const selected: Selected[] = [];
  const measurements: { viewport: number; inbox: number; ask: number; primary: number }[] = [];
  try {
    let page = await launch();
    // The fixture pages (add-browser-session-sources group 17): Gmail with the removed default six, Apple Mail through
    // the fixture iCloud, Slack with the removed default corpus and #eng chosen, and the fixture WhatsApp Web.
    const fixtureApp = app as ElectronApplication;
    await connectGmailDefaultSix(fixtureApp, page, profile);
    if (process.platform !== 'win32') {
      expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
      await connectAppleMailFixture(fixtureApp, page, profile);
    }
    await connectWhatsappFixtureWith(fixtureApp, page, profile, []);
    await connectSlackFixtureWith(fixtureApp, page, profile, () =>
      addSlackCorpus(fixtureApp, SLACK_ACME.team, defaultSlackCorpus(Number(now))),
    );
    await chooseDefaultSlackCorpus(
      page,
      slackAccountId(profile, SLACK_ACME),
      SLACK_DEFAULT_CHOSEN.filter((id) => id !== 'C2RANDOM'),
    );
    await slackFirstImportDone(profile);
    // The fixture Apple Account never reaches the settled state this wait reads; its connect waited for its messages.
    await settledInboxFixtures(
      page,
      sources.filter((source) => source !== 'apple-mail'),
    );
    const live = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      for (const source of sources) {
        const table = {
          slack: 'slack_messages',
          imessage: 'imessage_messages',
          whatsapp: 'whatsapp_messages',
          gmail: 'gmail_messages',
          'apple-mail': 'apple_mail_messages',
        }[source];
        const condition =
          source === 'slack'
            ? 'WHERE system=0 AND thread_ts IS NOT NULL AND ts<>thread_ts'
            : source === 'imessage'
              ? 'WHERE reply_to_guid IS NOT NULL'
              : source === 'whatsapp'
                ? 'WHERE quoted_message_id IS NOT NULL'
                : '';
        const row = live
          .prepare(`SELECT record_id recordId,account_id accountId FROM ${table} ${condition} LIMIT 1`)
          .get() as Omit<Selected, 'source'>;
        expect(row, source).toBeDefined();
        selected.push({ source, ...row });
      }
    } finally {
      live.close();
    }
    await app!.close();
    app = undefined;
    const db = new Database(join(profile, 'brief.db'));
    try {
      const at = Date.now();
      // Archived-only mail remains held, with no qualifying Inbox message.
      db.prepare(
        "UPDATE apple_mail_messages SET mailbox_key='imap://AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/Archive'",
      ).run();
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('reader','Reader',?,?,'answer')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('question','reader',NULL,0,'user','Read these threads','complete',?,?)",
      ).run(at, at);
      const answer =
        selected.map((row) => `${row.source} {{cite:content:${row.recordId}}}`).join('\n\n') +
        '\n\nUnavailable {{cite:content:gone}}\n\n' +
        Array.from(
          { length: 40 },
          (_, i) =>
            `Answer paragraph ${i}. This retained answer provides enough text for independent scrolling.${i === 20 ? ` {{cite:content:${selected[0]!.recordId}}}` : ''}`,
        ).join('\n\n');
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
      for (const [i, row] of [
        ...selected,
        { source: 'slack' as const, recordId: 'gone', accountId: selected[0]!.accountId },
      ].entries())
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
    // Observe the real main IPC handlers; do not replace provider/model results.
    await app!.evaluate(({ ipcMain }) => {
      const state = globalThis as typeof globalThis & {
        askReaderLimits?: number[];
        askReaderSends?: number;
        askReaderChanges?: number;
        askReaderFailures?: number;
      };
      state.askReaderLimits = [];
      state.askReaderSends = 0;
      state.askReaderChanges = 0;
      state.askReaderFailures = 0;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      for (const channel of ['brief:readAskThreadChatHistory', 'brief:readAskThreadEmailHistory', 'brief:askSend']) {
        const handler = handlers.get(channel);
        if (!handler) throw new Error(`Missing IPC handler ${channel}`);
        handlers.set(channel, async (...args: unknown[]) => {
          if (channel === 'brief:askSend') state.askReaderSends!++;
          else {
            const transport = args[1] as { __briefRead?: { args: unknown[] } };
            const request = transport.__briefRead ? transport.__briefRead.args[0] : transport;
            state.askReaderLimits!.push((request as { limit: number }).limit);
          }
          try {
            return await handler(...args);
          } catch (error) {
            if (String(error).includes('ask-thread-changed')) state.askReaderChanges!++;
            else state.askReaderFailures!++;
            throw error;
          }
        });
      }
    });
    const ask = async () => {
      await page.evaluate(() => {
        location.hash = '/ask/reader';
      });
      await expect(page.getByTestId('ask-answer-answer')).toBeVisible();
    };
    await ask();
    const question = page.getByTestId('ask-question');
    await question.fill('Keep this follow-up');
    await question.evaluate((el) => {
      el.setAttribute('data-retained-composer', 'true');
    });
    const chips = page.getByTestId('ask-answer-answer').locator('a.citation-chip');
    const close = async () => {
      await page.getByTestId('inbox-close-reader').click();
      await expect(page.getByTestId('ask-thread-pane')).toHaveCount(0);
    };
    await test.step('opens five exact held native contexts without leaving Ask', async () => {
      for (const [i, row] of selected.entries()) {
        await chips.nth(i).click();
        await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
        await expect.poll(() => page.evaluate(() => location.hash)).toContain(`/ask/reader?thread=copy-${i}`);
        if (row.source === 'gmail' || row.source === 'apple-mail')
          await expect(page.locator(`[data-inbox-email="${row.recordId}"]`)).toBeVisible();
        else await expect(page.locator(`[data-chat-record="${row.recordId}"]`)).toBeVisible();
        const frame = page.getByTestId('conversation-reader-frame');
        await expect(frame.locator('.reader-pane-title')).not.toHaveText('Loading conversation…');
        if (row.source === 'gmail' || row.source === 'apple-mail') {
          await expect(frame.locator(`[data-inbox-email="${row.recordId}"] .mail-reader__body`)).toBeVisible();
        }
        await expect(frame.getByRole('heading', { name: 'Email thread', exact: true })).toHaveCount(0);
        await expect(frame.getByText(/\d[\d,]* held (messages|emails) · Only imported/)).toHaveCount(0);
        const titleBox = (await frame.locator('.reader-pane-title').boundingBox())!;
        if (row.source === 'gmail' || row.source === 'apple-mail') {
          // The selected message's actions end the sender line, below the title (unify-inbox-reader-headers D3).
          const actionBox = (await frame.locator('.reader-pane-mail-actions').boundingBox())!;
          expect(actionBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
        }
        // Every source has the same two lines: the pane controls end line 1, and the title has line 2 to itself.
        const end = (await frame.getByTestId('reader-header-end').boundingBox())!;
        expect(end.y + end.height).toBeLessThanOrEqual(titleBox.y + 1);
        expect(titleBox.width).toBeGreaterThan((await frame.boundingBox())!.width - 120);
        if (row.source === 'imessage' || row.source === 'whatsapp') {
          const bubble = frame.locator('.chat-message__bubble').first();
          await expect(bubble).toBeVisible();
          await expect(bubble.locator('header, time, .chat-message-actions')).toHaveCount(0);
          expect(await bubble.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(
            /rgb\((255, 255, 255|28, 28, 26)\)/,
          );
        }
        if (row.source === 'imessage' || row.source === 'whatsapp') {
          const foregrounds = await frame
            .locator('.chat-message--outgoing .markdown-viewer')
            .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).color));
          for (const color of foregrounds) expect(color).toBe('rgb(255, 255, 255)');
        }
        if (row.source === 'imessage') {
          const replies = frame.locator('.inbox-discussion .inbox-history-list');
          await expect(replies).toHaveCount(1);
          await expect.poll(() => replies.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThan(280);
        }
        await page.screenshot({ path: testInfo.outputPath(`approved-alignment-${row.source}.png`) });
        await expect(frame.locator('[data-testid="inbox-toggle-read"]')).toHaveCount(0);
        await expect(
          frame.locator('.brief-inbox__reader-head').getByRole('button', { name: /Previous|Next|Latest/ }),
        ).toHaveCount(0);
        const exactMessage =
          row.source === 'gmail' || row.source === 'apple-mail'
            ? frame.locator(`[data-inbox-email="${row.recordId}"]`)
            : frame.locator(`[data-chat-record="${row.recordId}"]`);
        const exactActions =
          row.source === 'gmail' || row.source === 'apple-mail' ? emailActions(page, row.recordId) : exactMessage;
        await expect(exactActions.getByRole('button', { name: 'Mark unread', exact: true })).toBeAttached();
        // The live thread pane offers the functional exact-message star: Only in Brief, except Gmail's, which syncs to
        // STARRED (WS-03 PR4) and names no status while unstarred.
        const star = exactActions.getByRole('button', { name: 'Star', exact: true });
        await expect(star).toBeEnabled();
        await expect(star).not.toHaveAttribute('aria-disabled');
        await expect(star).toHaveAttribute('aria-pressed', /true|false/);
        await expect(star).toHaveAttribute('title', row.source === 'gmail' ? /^Star(red · Synced)?$/ : /Only in Brief/);
        await expect(question).toHaveValue('Keep this follow-up');
        await expect(question).toHaveAttribute('data-retained-composer', 'true');
        await close();
      }
    });
    await test.step('matches Inbox at desktop widths', async () => {
      for (const width of [1440, 1200]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((row) => {
          location.hash = `/inbox?source=${row.source}&account=${encodeURIComponent(row.accountId)}&record=${encodeURIComponent(row.recordId)}`;
        }, selected[0]!);
        await expect(page.getByTestId('inbox-conversation-reader')).toBeVisible();
        const inboxWidth = (await page.getByTestId('conversation-reader-frame').boundingBox())!.width;
        await ask();
        await chips.first().click();
        await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
        const readerWidth = (await page.getByTestId('conversation-reader-frame').boundingBox())!.width;
        const primaryWidth = (await page.locator('.brief-ask__primary').boundingBox())!.width;
        measurements.push({ viewport: width, inbox: inboxWidth, ask: readerWidth, primary: primaryWidth });
        expect(Math.abs(readerWidth - inboxWidth)).toBeLessThanOrEqual(2);
        // Ask takes 3 parts and the reader 5; Ask never goes under min(444px, half) (the Inbox split).
        const total = primaryWidth + readerWidth;
        const expectedPrimary = Math.max((total * 3) / 8, Math.min(444, total / 2));
        expect(Math.abs(primaryWidth - expectedPrimary)).toBeLessThanOrEqual(2);
        await page.screenshot({ path: testInfo.outputPath(`ask-reader-${width}.png`) });
        await close();
      }
    });
    await test.step('restores the Assistant list, conversation and Ask anchor on close', async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await question.fill('Keep this follow-up');
      const scroll = page.locator('.brief-ask__thread-scroll');
      await scroll.evaluate((el) => {
        el.scrollTop = 150;
      });
      const answer = page.getByTestId('ask-answer-answer');
      // Measure after the browser has brought the activating citation into view.
      const activatingCitation = chips.nth(sources.length - 1);
      await activatingCitation.scrollIntoViewIfNeeded();
      const top = (await answer.boundingBox())!.y;
      await activatingCitation.click();
      const previousScroll = await scroll.evaluate((el) => el.scrollTop);
      const reader = page.getByTestId('conversation-reader-frame');
      await reader.evaluate((el) => {
        el.scrollTop = 150;
      });
      expect(await scroll.evaluate((el) => el.scrollTop)).toBe(previousScroll);
      const frameTop = (await reader.boundingBox())!.y;
      expect(Math.abs((await page.getByTestId('inbox-reader-bar').boundingBox())!.y - frameTop)).toBeLessThanOrEqual(2);
      await close();
      expect(Math.abs((await answer.boundingBox())!.y - top)).toBeLessThanOrEqual(2);
      await expect(page.getByRole('complementary', { name: 'Answer evidence' })).toHaveCount(0);
      await expect(page.getByTestId('chats-column')).toBeVisible();
      expect(
        Math.abs(
          (await page.locator('.brief-ask__primary').boundingBox())!.width -
            ((await page.locator('.brief-ask__layout').boundingBox())!.width -
              (await page.getByTestId('chats-column').boundingBox())!.width),
        ),
      ).toBeLessThanOrEqual(2);
      await expect(question).toHaveValue('Keep this follow-up');
    });
    await test.step('preserves a mid-answer anchor across width and compact reflow', async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const paragraph = page.getByTestId('ask-answer-answer').locator('p').filter({ hasText: 'Answer paragraph 20.' });
      await paragraph.scrollIntoViewIfNeeded();
      const before = (await paragraph.boundingBox())!.y;
      await paragraph.locator('a.citation-chip').click();
      await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
      expect(Math.abs((await paragraph.boundingBox())!.y - before)).toBeLessThanOrEqual(2);
      await page.setViewportSize({ width: 1200, height: 900 });
      await expect.poll(async () => Math.abs((await paragraph.boundingBox())!.y - before)).toBeLessThanOrEqual(2);
      await page.setViewportSize({ width: 768, height: 900 });
      await expect(question).toBeHidden();
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(async () => Math.abs((await paragraph.boundingBox())!.y - before)).toBeLessThanOrEqual(2);
      await close();
      expect(Math.abs((await paragraph.boundingBox())!.y - before)).toBeLessThanOrEqual(2);
    });
    await test.step('keeps compact reader controls reachable', async () => {
      for (const width of [900, 768]) {
        await page.setViewportSize({ width, height: 900 });
        await ask();
        await chips.first().click();
        await expect(page.getByTestId('inbox-close-reader')).toBeInViewport();
        await expect(question).toBeAttached();
        await expect(question).toBeHidden();
        // Separate CDP measurements can straddle a responsive/scrollbar layout update on Windows.
        // Compare one browser layout, and retain the same two-pixel constraint after it settles.
        await expect
          .poll(() =>
            page.evaluate(() => {
              const reader = document.querySelector('[data-testid="conversation-reader-frame"]')!;
              const workspace = document.querySelector('.brief-ask__layout')!;
              return Math.abs(reader.getBoundingClientRect().width - workspace.getBoundingClientRect().width);
            }),
          )
          .toBeLessThanOrEqual(2);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
        ).toBe(true);
        // When a Slack citation opens a native thread, that thread owns Escape inside it.
        await page.getByTestId('inbox-close-reader').press('Escape');
        await expect(question).toBeVisible();
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'dark');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await chips.first().click();
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
      await expect(question).toBeHidden();
      await expect(page.getByTestId('inbox-close-reader')).toBeInViewport();
      expect(await page.evaluate(() => innerWidth)).toBeLessThanOrEqual(900);
      await page.screenshot({ path: testInfo.outputPath('ask-reader-dark-zoom.png') });
      await close();
      await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    });
    await test.step('keeps unavailable evidence and legacy saved copies accessible', async () => {
      await chips.nth(sources.length).click();
      await expect(page.getByText('This thread is no longer available on this branch or device.')).toBeVisible();
      await page.getByRole('link', { name: 'View saved copy' }).click();
      await expect(page.locator('.saved-source__body')).toContainText('Frozen slack evidence');
      const legacyCopy = selected.findIndex((row) => row.source === 'gmail');
      expect(legacyCopy).toBeGreaterThanOrEqual(0);
      await page.evaluate((index) => {
        location.hash = '/ask/reader/sources/copy-' + index + '?open=inbox';
      }, legacyCopy);
      await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
      await expect.poll(() => page.evaluate(() => location.hash)).toContain('/ask/reader?thread=copy-' + legacyCopy);
    });
    const observed = await app!.evaluate(() => {
      const state = globalThis as typeof globalThis & { askReaderLimits: number[]; askReaderSends: number };
      return { limits: state.askReaderLimits, sends: state.askReaderSends };
    });
    expect(observed.limits.length).toBeGreaterThan(0);
    expect(observed.limits.every((limit) => limit === 25)).toBe(true);
    expect(observed.sends).toBe(0);
    await testInfo.attach('reader-geometry', { body: JSON.stringify(measurements), contentType: 'application/json' });
  } finally {
    if (app) {
      const diagnostics = await app.evaluate(() => {
        const state = globalThis as typeof globalThis & { askReaderChanges?: number; askReaderFailures?: number };
        return { changedReads: state.askReaderChanges, otherFailures: state.askReaderFailures };
      });
      await testInfo.attach('reader-read-races', {
        body: JSON.stringify(diagnostics),
        contentType: 'application/json',
      });
    }
    await app?.close();
    owner.cleanup();
  }
});

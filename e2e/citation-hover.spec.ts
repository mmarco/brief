/** Saved evidence inspection, without a model or provider double. */
import { test, expect } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

test('citation previews preserve frozen identity across pointer, keyboard, touch and branch navigation', async () => {
  test.setTimeout(180_000);
  const owner = createTestProfile();
  const dir = owner.profileDir;
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir);
    await (await app.firstWindow()).waitForFunction(() => !!window.brief);
    await app.close();
    app = undefined;
    const db = new Database(join(dir, 'brief.db'));
    try {
      const at = Date.now();
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('preview-chat','Saved evidence',?,?,'a2')",
      ).run(at, at);
      const message = db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES(?,'preview-chat',?,?,?,?,'complete',?,?)",
      );
      message.run('u1', null, 0, 'user', 'What did we agree?', at, at);
      message.run(
        'a1',
        'u1',
        1,
        'assistant',
        'First {{cite:content:one}} and again {{cite:content:one}}. Later-only {{cite:content:two}} stays literal.',
        at,
        at,
      );
      message.run('u2', 'a1', 2, 'user', 'And the follow-up?', at, at);
      message.run(
        'a2',
        'u2',
        3,
        'assistant',
        'Inherited {{cite:content:one}}. Partial {{cite:content:two}}. Missing {{cite:content:missing}}.',
        at,
        at,
      );
      message.run('alternate', 'u2', 3, 'assistant', 'Alternate answer {{cite:content:three}}.', at, at);
      // The later status refresh updates held activity; it must not insert a temporary
      // tool row that shifts the hovered citation away from the stationary pointer.
      db.prepare(
        "INSERT INTO chat_tool_calls(id,chat_id,message_id,seq,name,arguments_json,status,result_text,record_ids_json,started_at,finished_at) VALUES('preview-refresh','preview-chat','a2',0,'get_record','{}','ok','{}','[]',?,?)",
      ).run(at, at);
      const insert =
        db.prepare(`INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,sent_as)
        VALUES(?,'preview-chat',?,?,'gmail','work',?,0,?,?,'retrieval',?,'source','absent-account',?,1,?)`);
      const entry = (bodyStatus: string) =>
        JSON.stringify({
          timestampMissing: true,
          threadId: null,
          bodyStatus,
          deepLink: null,
          participants: [],
          metadataLines: [],
          topics: [],
        });
      insert.run(
        'old-copy',
        'a1',
        'one',
        'Original evidence',
        entry('ok'),
        '**Old frozen wording** [label](https://remote.invalid) ![photo](https://remote.invalid/image) ' +
          'Evidence '.repeat(15000),
        at,
        'one',
        'whole',
      );
      insert.run(
        'new-copy',
        'a2',
        'one',
        'Newer duplicate must not replace original',
        entry('ok'),
        'Newer wording',
        at,
        'one',
        'whole',
      );
      insert.run(
        'partial-copy',
        'a2',
        'two',
        'A long partial source title that wraps across the narrow citation card without hiding its action',
        entry('partial'),
        '# Partial frozen wording\n\n*unfinished',
        at,
        'two',
        'snippet',
      );
      insert.run(
        'alternate-copy',
        'alternate',
        'three',
        'Alternate evidence',
        entry('source-empty'),
        '',
        at,
        'three',
        'whole',
      );
    } finally {
      db.close();
    }
    app = await launchServices(dir);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      location.hash = '/ask/preview-chat';
    });
    const first = page.getByTestId('ask-answer-a1').locator('a.citation-chip').first();
    const inherited = page.getByTestId('ask-answer-a2').locator('a.citation-chip').first();
    const partial = page.getByTestId('ask-answer-a2').locator('a.citation-chip').nth(1);
    const card = page.getByTestId('citation-preview');
    await expect(inherited).toHaveAttribute('href', '#/ask/preview-chat?thread=old-copy');
    await expect(page.getByTestId('ask-answer-a1').locator('a.citation-chip')).toHaveCount(2);
    await expect(page.getByTestId('ask-answer-a1')).toContainText('{{cite:content:two}}');
    await expect(page.getByTestId('ask-answer-a2')).toContainText('{{cite:content:missing}}');
    await expect(page.getByTestId('ask-answer-a2').locator('a.citation-chip')).toHaveCount(2);
    const before = await page.evaluate(() => window.brief.getChat('preview-chat'));
    expect(before?.toolCalls.find((call) => call.id === 'preview-refresh')).toMatchObject({
      messageId: 'a2',
      status: 'ok',
    });
    const remote: string[] = [];
    page.on('request', (request) => {
      if (/^https?:\/\/remote\.invalid|^brief-media:/.test(request.url())) remote.push(request.url());
    });
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = [];
      (globalThis as unknown as { citationCalls: string[] }).citationCalls = calls;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      for (const [channel, original] of [...handlers]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (...args) => {
          calls.push(channel);
          const result = await original(...args);
          if (
            channel === 'brief:getChat' &&
            (globalThis as unknown as { citationSourceAvailable?: boolean }).citationSourceAvailable &&
            result
          ) {
            const view = result as import('../src/shared/web/types').ChatView;
            return {
              ...view,
              items: view.items.map((item) => (item.id === 'old-copy' ? { ...item, sourceRemoved: false } : item)),
            };
          }
          return result;
        });
      }
    });

    // Hover's implicit scroll can deliver its scroll event after pointerenter,
    // which correctly dismisses the preview. Finish layout and that scroll
    // before the pointer enters; later assertions still verify scroll dismissal.
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await inherited.scrollIntoViewIfNeeded();
    await inherited.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await page.mouse.move(2, 2);
    await inherited.hover();
    await expect(card).toBeVisible();
    await expect(card.locator('h2')).toHaveText('Original evidence');
    await expect(card).toContainText('Old frozen wording label');
    await expect(card).toContainText('Whole record');
    await expect(card).toContainText('Live source removed');
    await expect(card.getByTestId('citation-preview-open')).toHaveAttribute(
      'href',
      '#/ask/preview-chat?thread=old-copy',
    );
    expect(await inherited.evaluate((element) => document.activeElement === element)).toBe(false);
    // Refresh only the already-loaded source-status fact through the normal session event boundary.
    await app.evaluate(({ BrowserWindow }) => {
      (globalThis as unknown as { citationSourceAvailable: boolean }).citationSourceAvailable = true;
      BrowserWindow.getAllWindows()[0]!.webContents.send('brief:chat-tool', {
        chatId: 'preview-chat',
        messageId: 'a2',
        toolCall: {
          id: 'preview-refresh',
          messageId: 'a2',
          seq: 0,
          name: 'get_record',
          arguments: {},
          status: 'ok',
          error: null,
          resultText: '{}',
          recordIds: [],
          startedAt: Date.now(),
          finishedAt: Date.now(),
        },
      });
    });
    await expect(card).not.toContainText('Live source removed');
    await expect(card.locator('h2')).toHaveText('Original evidence');
    await expect(card.getByTestId('citation-preview-open')).toHaveAttribute(
      'href',
      '#/ask/preview-chat?thread=old-copy',
    );
    // Wait for Popper to settle after the removed-status line changes the height.
    let previousBounds = '';
    await expect
      .poll(async () => {
        const bounds = JSON.stringify(await card.boundingBox());
        const stable = bounds === previousBounds;
        previousBounds = bounds;
        return stable;
      })
      .toBe(true);
    await page.mouse.move(2, 2);
    await inherited.hover();
    const anchorBounds = (await inherited.boundingBox())!;
    const cardBounds = (await card.boundingBox())!;
    const gapY =
      cardBounds.y < anchorBounds.y
        ? (cardBounds.y + cardBounds.height + anchorBounds.y) / 2
        : (anchorBounds.y + anchorBounds.height + cardBounds.y) / 2;
    await page.mouse.move(anchorBounds.x + anchorBounds.width / 2, gapY);
    await page.waitForTimeout(450);
    await expect(card).toBeVisible();
    await card.hover();
    await page.waitForTimeout(450);
    await expect(card).toBeVisible();
    await page.mouse.move(2, 2);
    await page.waitForTimeout(180);
    await expect(card).toBeVisible();
    await inherited.hover();
    await expect(card).toBeVisible();
    await page.waitForTimeout(450);
    await expect(card).toBeVisible();
    await page.mouse.move(2, 2);
    await expect(card).toHaveCount(0);
    await partial.hover();
    await expect(card).toContainText('Snippet only');
    await expect(card).toContainText('Body status: partial');
    await expect(card).toContainText('Partial frozen wording');
    await inherited.hover();
    await expect(card).toHaveCount(1);
    await expect(card.locator('h2')).toHaveText('Original evidence');

    await inherited.focus();
    await page.keyboard.press('Tab');
    await expect(card.getByTestId('citation-preview-title')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(card.getByTestId('citation-preview-open')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(card.getByTestId('citation-preview-title')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(inherited).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(card.getByTestId('citation-preview-title')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(inherited).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(card.getByTestId('citation-preview-title')).toBeFocused();
    const inspectCalls = await app.evaluate(() => (globalThis as unknown as { citationCalls: string[] }).citationCalls);
    // The window's warm first pages (speed-inbox-and-unread; Inbox All and Unread for the saved source choice) read on
    // their own schedule (launch, focus, changes); they are not the citation card's reads.
    const warmFiller = new Set(['brief:listInboxConversations']);
    expect(
      inspectCalls.filter(
        (channel) =>
          !warmFiller.has(channel) && /inspect|media|attachment|read|contact|askSend|askRegenerate/i.test(channel),
      ),
    ).toEqual([]);
    expect(remote).toEqual([]);
    expect((await page.evaluate(() => window.brief.getChat('preview-chat')))?.messages).toEqual(before?.messages);
    const openSavedFallback = async () => {
      await expect.poll(() => page.evaluate(() => location.hash)).toContain('?thread=old-copy');
      await expect(page.getByText('This thread is no longer available on this branch or device.')).toBeVisible();
      await page.getByRole('link', { name: 'View saved copy' }).click();
    };
    await page.keyboard.press('Enter');
    await openSavedFallback();
    await expect(page.locator('.saved-source__body')).toContainText('Old frozen wording');
    await expect(card).toHaveCount(0);
    await page.getByRole('button', { name: /^Back to / }).click();
    await page.getByTestId('inbox-close-reader').click();
    await inherited.hover();
    const titleLink = card.getByTestId('citation-preview-title');
    await expect(titleLink).toHaveAttribute('href', '#/ask/preview-chat?thread=old-copy');
    await titleLink.hover();
    expect(await titleLink.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe('underline');
    await titleLink.click();
    await openSavedFallback();
    await expect(page.locator('.saved-source__body')).toContainText('Old frozen wording');
    await page.getByRole('button', { name: /^Back to / }).click();
    await page.getByTestId('inbox-close-reader').click();
    await inherited.click();
    await openSavedFallback();
    await expect(page.locator('.saved-source__body')).toBeVisible();
    await page.getByRole('button', { name: /^Back to / }).click();
    await page.getByTestId('inbox-close-reader').click();

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await inherited.scrollIntoViewIfNeeded();
    const box = (await inherited.boundingBox())!;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(card).toBeVisible();
    await page.waitForTimeout(500);
    await expect(card).toBeVisible();
    await expect(page.getByTestId('ask-page')).toBeVisible();
    await card.getByTestId('citation-preview-open').click();
    await openSavedFallback();
    await expect(page.locator('.saved-source__body')).toBeVisible();
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await page.getByRole('button', { name: /^Back to / }).click();
    await page.getByTestId('inbox-close-reader').click();

    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'system');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await expect(page.locator('body')).toHaveAttribute('data-theme', scheme);
      await page.setViewportSize({ width: 860, height: 720 });
      await partial.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await page.mouse.move(2, 2);
      await partial.hover();
      await expect(card).toBeVisible();
      const bounds = await card.boundingBox();
      const pane = await page.getByTestId('ask-thread-scroll').boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(pane!.x - 1);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(pane!.x + pane!.width + 1);
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(721);
      expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      expect(await card.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
      await expect(card.getByTestId('citation-preview-open')).toBeVisible();
      expect(await card.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      await test.info().attach(`citation-${scheme}`, { body: await page.screenshot(), contentType: 'image/png' });
      await page.getByTestId('ask-thread-scroll').evaluate((el) => el.dispatchEvent(new Event('scroll')));
      await expect(card).toHaveCount(0);
    }
    for (const width of [860, 600, 1440]) {
      await page.setViewportSize({ width, height: 400 });
      await partial.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await page.mouse.move(2, 2);
      await partial.hover();
      await expect(card).toBeVisible();
      const content = card.locator('.citation-preview__content');
      await expect.poll(() => content.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      // The shared app-bar height changes the available collision space. Assert
      // the evidence that stays visible, whichever adaptive card size fits.
      const status = card.locator(':is(.citation-preview__meta, .citation-preview__status):visible');
      await expect(status).toHaveCount(1);
      await expect(status).toContainText('Snippet only');
      await expect(status).toContainText('Body status: partial');
      expect(await card.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      // Read one layout snapshot while the popover settles its collision position.
      await expect
        .poll(() =>
          card.evaluate((el) => {
            const bounds = el.getBoundingClientRect();
            const action = el.querySelector('[data-testid="citation-preview-open"]')!.getBoundingClientRect();
            return {
              actionFits: action.bottom <= bounds.bottom,
              viewportFits: bounds.top >= 0 && bounds.bottom <= 400,
            };
          }),
        )
        .toEqual({ actionFits: true, viewportFits: true });
      await expect(card.getByTestId('citation-preview-open')).toBeVisible();
      await test
        .info()
        .attach(`citation-no-scroll-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    await partial.scrollIntoViewIfNeeded();
    await page.waitForTimeout(100);
    await page.mouse.move(2, 2);
    await partial.hover();
    await page.mouse.move(2, 2);
    await page.getByTestId('ask-answer-a2').getByRole('button', { name: 'Next answer' }).click();
    await expect(page.getByTestId('ask-answer-alternate')).toBeVisible();
    await expect(card).toHaveCount(0);
    await page.getByTestId('ask-answer-alternate').locator('a.citation-chip').hover();
    await expect(card).toContainText('No text in saved copy');
    await expect(card).toContainText('Body status: source-empty');
    await expect(card.getByTestId('citation-preview-open')).toHaveAttribute(
      'href',
      '#/ask/preview-chat?thread=alternate-copy',
    );
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(card).toHaveCount(0);
    // A pending old timer cannot remove a new chat's preview.
    await page.evaluate(() => {
      location.hash = '/ask/preview-chat';
    });
    // As for each hover above: bring the chip into view and move the pointer off it first. The reopened chat can put
    // this chip where the pointer already is, and a pointer that does not move enters nothing.
    await first.scrollIntoViewIfNeeded();
    await page.mouse.move(2, 2);
    await first.hover();
    await expect(card.locator('h2')).toHaveText('Original evidence');
    await page.waitForTimeout(450);
    await expect(card).toBeVisible();
  } finally {
    await app?.close();
    owner.cleanup();
  }
});

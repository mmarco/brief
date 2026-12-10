import { openContent } from './helpers/settings';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { settledInboxFixtures } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { expectTopBarLead } from './helpers/topBarGeometry';

test('drill-down history restores Ask and names destinations across readers and people', async ({}, testInfo) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-navigation-history-'));
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_CONTACTS_FIXTURE: '1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    return page;
  };
  try {
    let page = await launch();
    // Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six (browser session).
    await connectGmailDefaultSix(app!, page, profile);
    expect(
      (await page.evaluate(() => window.brief.listConnectorStatus())).find((s) => s.id === 'gmail')?.accounts?.[0]
        ?.state,
    ).toMatch(/^(connected|importing)$/);
    await settledInboxFixtures(page, ['gmail']);
    await app!.close();
    app = undefined;

    const db = new Database(join(profile, 'brief.db'));
    try {
      const records = db
        .prepare('SELECT record_id recordId, account_id accountId FROM gmail_messages ORDER BY record_id LIMIT 2')
        .all() as Array<{ recordId: string; accountId: string }>;
      expect(records).toHaveLength(2);
      const at = Date.now();
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('navigation','Navigation research',?,?,'navigation-answer')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('navigation-question','navigation',NULL,0,'user',?,'complete',?,?)",
      ).run(
        'Review the navigation research with Eduardo Milagre, 李明 and Zoë — preserve this deliberately long question when moving between screens',
        at,
        at,
      );
      const answer = Array.from(
        { length: 60 },
        (_, index) =>
          `Research paragraph ${index}. This answer is deliberately long enough to keep a meaningful reading position.${index === 10 ? ` {{cite:content:${records[0]!.recordId}}}` : index === 30 ? ` {{cite:content:${records[1]!.recordId}}}` : ''}`,
      ).join('\n\n');
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('navigation-answer','navigation','navigation-question',1,'assistant',?,'complete',?,?)",
      ).run(answer, at, at);
      const insert =
        db.prepare(`INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,sent_as)
        VALUES(?,'navigation','navigation-answer',?,'gmail','work',?,0,?,?,'retrieval',?,'source',?,?,1,'whole')`);
      records.forEach((record, index) =>
        insert.run(
          `navigation-copy-${index}`,
          record.recordId,
          `Research source ${index + 1}`,
          JSON.stringify({
            timestampMissing: true,
            threadId: null,
            bodyStatus: 'ok',
            deepLink: null,
            participants: [],
            metadataLines: [],
            topics: [],
          }),
          `Frozen research source ${index + 1}`,
          at,
          record.accountId,
          record.recordId,
        ),
      );
    } finally {
      db.close();
    }

    page = await launch();
    await app!.evaluate(({ ipcMain }) => {
      const counters = globalThis as typeof globalThis & { navigationAskSends: number };
      counters.navigationAskSends = 0;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const send = handlers.get('brief:askSend');
      if (!send) throw new Error('Missing explicit Ask handler');
      handlers.set('brief:askSend', (...args: unknown[]) => {
        counters.navigationAskSends++;
        return send(...args);
      });
    });
    const row = page.getByTestId('navigation-history');
    const back = row.getByRole('button', { name: /^Back/ });
    const forward = row.getByRole('button', { name: /^Forward/ });
    const inspectRow = async (prefix: string) => {
      for (const width of [1440, 736, 358]) {
        await page.setViewportSize({ width, height: 900 });
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          await page.evaluate((scheme) => {
            localStorage.setItem('brief.appearance', scheme);
            window.dispatchEvent(new Event('brief:appearance-change'));
          }, colorScheme);
          await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', colorScheme);
          const compact = width <= 1100;
          // Value: protects=Back and Forward sit in the top bar after the navigation toggle and before the search
          // field at every width, apart and inside the bar, and the sidebar holds none; fails_when=the chevrons return
          // to the sidebar header or the sheet, overlap the toggle or the field, or push the bar wider than the
          // window; why_new=add-collapsible-left-navigation 2.4.
          await expect(row).toHaveCount(1);
          await expect(page.locator('.top-bar').getByTestId('navigation-history')).toHaveCount(1);
          if (!compact)
            await expect(page.getByTestId('shell-sidebar').getByTestId('navigation-history')).toHaveCount(0);
          await expectTopBarLead(page, { compact, search: true });
          const bounds = (await row.boundingBox())!;
          const left = (await back.boundingBox())!;
          const right = (await forward.boundingBox())!;
          expect([left.width, left.height, right.width, right.height]).toEqual([32, 32, 32, 32]);
          expect(left.x + left.width + 4).toBeCloseTo(right.x, 0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          expect(await page.locator('.top-bar').evaluate((element) => element.getBoundingClientRect().height)).toBe(
            compact ? 48 : 64,
          );
          await page.getByTestId('ask-thread-scroll').evaluate((element) => {
            element.scrollTop = 120;
          });
          expect((await row.boundingBox())!.y).toBe(bounds!.y);
          await page.screenshot({ path: testInfo.outputPath(`${prefix}-${width}-${colorScheme}.png`) });
          if (compact) {
            // The open sheet holds no chevrons, and the history shortcut does nothing while it is open.
            await page.getByTestId('shell-nav-toggle').click();
            const sheet = page.getByRole('dialog', { name: 'Navigation' });
            await expect(sheet).toBeVisible();
            await expect(sheet.getByTestId('navigation-history')).toHaveCount(0);
            if (width === 358 && prefix === 'labelled' && colorScheme === 'light') {
              const beforeOverlay = await page.evaluate(() => location.hash);
              await page.keyboard.press(process.platform === 'win32' ? 'Alt+ArrowLeft' : 'Meta+ArrowLeft');
              expect(await page.evaluate(() => location.hash)).toBe(beforeOverlay);
            }
            const close = page.getByRole('button', { name: 'Close panel' });
            // A tooltip may be the top layer. Move focus to Close panel before testing the sheet's Escape.
            await close.focus();
            await expect(page.getByRole('tooltip')).toHaveCount(0);
            await page.keyboard.press('Escape');
            await expect(sheet).toHaveCount(0);
            await expect(row).toHaveCount(1);
          }
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    };
    const openAsk = async () => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      await expect(back).toBeDisabled();
      await page
        .getByTestId('chats-column')
        .getByRole('link', { name: /^Review the navigation research/ })
        .click();
      await expect(page.getByTestId('ask-answer-navigation-answer')).toBeVisible();
      await expect(back).toHaveAccessibleName(/Back to (Ask|Assistant)/);
      await expect(forward).toBeDisabled();
    };
    await openAsk();
    const question = page.getByTestId('ask-question');
    await question.fill('Keep this unsent follow-up');
    const citations = page.getByTestId('ask-answer-navigation-answer').locator('a.citation-chip');
    await citations.nth(0).scrollIntoViewIfNeeded();
    const initialAnchor = await citations.nth(0).boundingBox();
    await citations.nth(0).click();
    await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
    await expect(back).toHaveAccessibleName(/Back to Ask:/);
    await citations.nth(1).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toContain('thread=navigation-copy-1');
    await expect(back).toBeEnabled();
    // The compact reader keeps the participants in Message details (compact Inbox reader).
    await page.getByRole('button', { name: 'Message details', exact: true }).click();
    const person = page.getByTestId('reader-mail-details').locator('a.content-inspector__person').first();
    await expect(person).toBeVisible();
    await person.click();
    await expect.poll(() => page.evaluate(() => location.hash)).toContain('/contact/');
    const personName = (await page.locator('.contact-header__name').innerText()).trim();
    await expect(back).toBeEnabled();
    await back.click();
    await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
    await expect(question).toHaveValue('Keep this unsent follow-up');
    await expect(forward).toHaveAccessibleName(
      new RegExp(`Forward to ${personName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
    await back.click();
    await expect.poll(() => page.evaluate(() => location.hash)).toContain('thread=navigation-copy-0');
    await page.locator('body').click({ position: { x: 700, y: 70 } });
    await page.keyboard.press(process.platform === 'win32' ? 'Alt+ArrowLeft' : 'Meta+ArrowLeft');
    await expect(page.getByTestId('ask-thread-pane')).toHaveCount(0);
    await expect(question).toHaveValue('Keep this unsent follow-up');
    await expect(back).toHaveAccessibleName(/Back to (Ask|Assistant)/);
    await expect(forward).toBeEnabled();
    await expect
      .poll(async () => Math.abs((await citations.nth(0).boundingBox())!.y - initialAnchor!.y))
      .toBeLessThanOrEqual(3);

    await question.focus();
    const editingAddress = await page.evaluate(() => location.hash);
    await page.keyboard.press(process.platform === 'win32' ? 'Alt+ArrowRight' : 'Meta+ArrowRight');
    expect(await page.evaluate(() => location.hash)).toBe(editingAddress);
    await forward.click();
    await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
    await page.getByTestId('inbox-close-reader').click();
    await expect(page.getByTestId('ask-thread-pane')).toHaveCount(0);
    await expect(back).toHaveAccessibleName(/Back to (Ask|Assistant)/);
    await expect(forward).toBeEnabled();
    await forward.click();
    await expect.poll(() => page.evaluate(() => location.hash)).toContain('thread=navigation-copy-1');

    await expect(back).toHaveAccessibleName(/Back to Ask:.*李明.*Zoë/);
    await forward.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(back).toBeFocused();
    expect(await back.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none');
    await expect(page.getByRole('tooltip')).toContainText('李明');
    await back.blur();
    await inspectRow('labelled');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await expect.poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await page.setViewportSize({ width: 358, height: 900 });
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await forward.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await back.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect((await forward.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    // The 44px touch targets still fit the 358px top bar beside the toggle and the search field.
    await expectTopBarLead(page, { compact: true, search: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await back.click();
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).not.toContain('thread=navigation-copy-1');
    await expect(page.getByTestId('shell-nav-toggle')).not.toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });

    await app!.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const resolve = handlers.get('brief:resolveAskThreadTarget');
      if (!resolve) throw new Error('Missing Ask reader resolver');
      (globalThis as typeof globalThis & { navigationResolve: typeof resolve }).navigationResolve = resolve;
      let fail = true;
      handlers.set('brief:resolveAskThreadTarget', (...args: unknown[]) => {
        if (fail) {
          fail = false;
          throw new Error('Owned navigation retry test');
        }
        return resolve(...args);
      });
    });
    await forward.click();
    await expect(page.getByRole('alert')).toContainText('Could not verify this thread');
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByTestId('ask-thread-pane')).toBeVisible();
    await back.click();
    await app!.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      handlers.set('brief:resolveAskThreadTarget', () => ({ kind: 'unavailable', reason: 'source-unavailable' }));
    });
    await forward.click();
    await expect(page.getByText('The source account is unavailable.', { exact: false })).toBeVisible();
    await expect(page.getByTestId('ask-thread-pane')).toHaveCount(0);
    await page.getByRole('link', { name: 'View saved copy', exact: true }).click();
    await expect(page.locator('.saved-source__body')).toContainText('Frozen research source 2');
    await expect(back).toBeEnabled();
    await back.click();
    await expect(page.getByText('The source account is unavailable.', { exact: false })).toBeVisible();
    await back.click();
    await expect(question).toHaveValue('Keep this unsent follow-up');
    await app!.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      handlers.set(
        'brief:resolveAskThreadTarget',
        (globalThis as typeof globalThis & { navigationResolve: (...args: unknown[]) => unknown }).navigationResolve,
      );
    });

    await openContent(page);
    await expect(back).toHaveAccessibleName(/Back to Settings/);
    await expect(forward).toBeDisabled();
    await openAsk();
    await expect(question).toHaveValue('');
    await question.fill('A fresh same-URL rail visit discards this draft');
    await openAsk();
    await expect(question).toHaveValue('');
    await page.reload();
    await expect(page.getByTestId('ask-answer-navigation-answer')).toBeVisible();
    await inspectRow('root');
    await page.setViewportSize({ width: 1440, height: 900 });
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await expect(page.getByTestId('shell-nav-toggle')).toBeVisible();
    await expect(back).toBeInViewport();
    await expect(forward).toBeInViewport();
    await expectTopBarLead(page, { compact: true, search: true });
    await page.getByTestId('shell-nav-toggle').click();
    await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Navigation' }).getByTestId('navigation-history')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('destination-dark-zoom.png') });
    await page.getByRole('button', { name: 'Close panel' }).press('Enter');
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    await page.reload();
    await expect(back).toBeDisabled();
    await expect(forward).toBeDisabled();
    expect(
      await app!.evaluate(() => (globalThis as typeof globalThis & { navigationAskSends: number }).navigationAskSends),
    ).toBe(0);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

/**
 * Markdown acceptance on owned source fixtures and saved rows; no Ask provider double.
 * preserve-source-formatting: a body stored as plain text (text mail, Apple Notes, iMessage) shows its characters as
 * typed, one stored line per line, with no Markdown structure. The rich Markdown checks therefore read a live
 * Obsidian note (its dialect is Markdown), a saved Ask copy and an Ask answer.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { stableInboxRead } from './helpers/inbox';
import { openSettings } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, fixtureFile } from './helpers/gmailFixtureMail';
import { readFileSync } from 'node:fs';
import { APPLE_FIXTURE_EMAIL, connectAppleFixture, holdAppleCalendarBack } from './helpers/appleBrowserFixture';
import { launchStockElectron } from './helpers/stockElectronLaunch';

const sources =
  process.platform === 'win32'
    ? (['gmail', 'apple-mail', 'imessage'] as const)
    : (['gmail', 'apple-mail', 'apple-notes', 'imessage'] as const);
const revealLabel = process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder';
/** The controls that reveal a file in `scope`: a Reveal button, or a mail chip's File actions menu. */
const fileControls = (scope: Page | Locator): Locator =>
  scope.getByRole('button', { name: new RegExp(`^(${revealLabel}|File actions)$`) });
const tables = {
  gmail: 'gmail_messages',
  'apple-mail': 'apple_mail_messages',
  'apple-notes': 'apple_notes_notes',
  imessage: 'imessage_messages',
};
const env = {
  BRIEF_GMAIL_FIXTURE: '1',
  BRIEF_APPLE_MAIL_FIXTURE: '1',
  BRIEF_APPLE_NOTES_FIXTURE: '1',
  BRIEF_IMESSAGE_FIXTURE: '1',
  BRIEF_OBSIDIAN_FIXTURE: '1',
  BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
};
const rich =
  '# Reader heading\n\n**Bold** *emphasis* ~~old~~\n\n> Quoted evidence\n\n1. First\n   - Nested\n\n- [x] Done\n- [ ] Pending\n\n[safe](https://example.com/markdown) [forged](/ask/forged)\n\n![remote](https://remote.invalid/image)\n\n| Name | Evidence | More |\n| --- | --- | --- |\n| Anna | ' +
  'wide'.repeat(180) +
  ' | last column |\n\n```\n  ' +
  'code'.repeat(500) +
  '\n```\n\n' +
  'token'.repeat(250) +
  '\n\n' +
  'lorem ipsum '.repeat(9797) +
  'END OF FULL BODY';

/**
 * The rich body in a Markdown reading: Markdown structure, safe media rules, overflow and focus. In a document reader
 * (an Obsidian note) the table element itself is the horizontal scroller (document-event-readers.css), so the check
 * reads that element there.
 */
async function bodyShape(page: Page, documentReader = false): Promise<void> {
  const viewer = page.locator('.markdown-viewer').first();
  await expect(viewer.locator('h1')).toHaveText('Reader heading');
  await expect(viewer.locator('blockquote')).toContainText('Quoted evidence');
  await expect(viewer.locator('ol ul li')).toHaveText('Nested');
  await expect(viewer.locator('table td').last()).toHaveText('last column');
  await expect(viewer.locator('input[type=checkbox]')).toHaveCount(2);
  await expect(viewer.locator('input[type=checkbox]').first()).toBeDisabled();
  await expect(viewer.locator('img,iframe,script,audio,video')).toHaveCount(0);
  await expect(viewer).toContainText('END OF FULL BODY');
  expect(await viewer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const code = viewer.locator('pre');
  expect(await code.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(code).toBeVisible();
  await code.focus();
  await expect(code).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => code.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  const region = viewer.getByRole('region', { name: 'Markdown table' });
  if (documentReader) {
    // A document reader wraps the long cell: the whole table fits the reader and its last column shows.
    const fit = await viewer.evaluate((el) => {
      const table = el.querySelector('table')!;
      const last = [...el.querySelectorAll('td')].at(-1)!.getBoundingClientRect();
      return {
        table: [table.scrollWidth, table.clientWidth],
        lastRight: last.right,
        viewerRight: el.getBoundingClientRect().right,
      };
    });
    expect(fit.table[0]!).toBeLessThanOrEqual(fit.table[1]! + 1);
    expect(fit.lastRight).toBeLessThanOrEqual(fit.viewerRight + 1);
  } else {
    expect(await region.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await region.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  }
  expect(
    await viewer
      .locator('p')
      .first()
      .evaluate((el) => getComputedStyle(el).whiteSpace),
  ).toBe('normal');
  expect(await code.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('pre');
  // A prose link keeps its inline reading affordance in every presentation,
  // rather than acquiring Ask's action-button border through the cascade.
  expect(
    await viewer
      .locator('.markdown-link')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth)),
  ).toBe(0);
  const typography = await viewer.evaluate((el) => {
    const heading = el.querySelector('h1')!;
    const paragraph = el.querySelector('p')!;
    const quote = el.querySelector('blockquote')!;
    const list = el.querySelector('ol')!;
    const nested = list.querySelector('ul')!;
    return {
      headingSize: parseFloat(getComputedStyle(heading).fontSize),
      paragraphSize: parseFloat(getComputedStyle(paragraph).fontSize),
      headingGap: parseFloat(getComputedStyle(heading).marginBottom),
      paragraphGap: parseFloat(getComputedStyle(paragraph).marginBottom),
      quoteInset: parseFloat(getComputedStyle(quote).paddingLeft),
      quoteRule: parseFloat(getComputedStyle(quote).borderLeftWidth),
      listGap: parseFloat(getComputedStyle(list).marginBottom),
      nestedIndent: nested.getBoundingClientRect().left - list.getBoundingClientRect().left,
    };
  });
  expect(typography.headingSize).toBeGreaterThan(typography.paragraphSize);
  for (const separation of [
    typography.headingGap,
    typography.paragraphGap,
    typography.quoteInset,
    typography.quoteRule,
    typography.listGap,
    typography.nestedIndent,
  ]) {
    expect(separation).toBeGreaterThan(0);
  }
  await linkFocus(viewer);
}

/**
 * Keyboard modality is active after scrolling; prose links and authorized citation routes must both expose a visible
 * focus indicator in either theme.
 */
async function linkFocus(viewer: Locator): Promise<void> {
  for (const target of [viewer.locator('.markdown-link').first(), viewer.locator('a.citation-chip').first()]) {
    if ((await target.count()) === 0) continue;
    await target.focus();
    await expect(target).toBeFocused();
    const focus = await target.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        visible: el.matches(':focus-visible'),
        outline: style.outlineStyle,
        width: parseFloat(style.outlineWidth),
        color: style.outlineColor,
      };
    });
    expect(focus.visible).toBe(true);
    expect(focus.outline).not.toBe('none');
    expect(focus.width).toBeGreaterThan(0);
    expect(focus.color).not.toBe('rgba(0, 0, 0, 0)');
  }
}

/** The rich body stored as plain text: every character as typed, no Markdown structure, safe media rules, no overflow. */
async function literalShape(viewer: Locator, whole = true): Promise<void> {
  await expect(viewer).toHaveAttribute('data-dialect', 'literal');
  await expect(viewer).toContainText('# Reader heading');
  await expect(
    viewer.locator('h1,h2,h3,h4,h5,h6,ol,ul,li,blockquote,table,pre,code,input,strong,em,del,hr'),
  ).toHaveCount(0);
  await expect(viewer.locator('img,iframe,script,audio,video')).toHaveCount(0);
  expect((await viewer.innerText()).split('\n').filter(Boolean).slice(0, 4)).toEqual([
    '# Reader heading',
    '**Bold** *emphasis* ~~old~~',
    '> Quoted evidence',
    '1. First',
  ]);
  if (!whole) return;
  await expect(viewer).toContainText('| Name | Evidence | More |');
  await expect(viewer).toContainText('END OF FULL BODY');
  expect(await viewer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await linkFocus(viewer);
}

test('Markdown is shared by retained source Content, Inbox and frozen Ask readers at compact width and zoom', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true, appleMail: true });
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  let observed: Page | undefined;
  try {
    app = await launchStockElectron(dir, env);
    let page = await app.firstWindow();
    observed = page;
    await page.waitForFunction(() => !!window.brief);
    for (const source of sources) {
      if (process.platform === 'win32' && source !== 'gmail') continue;
      // Gmail and Apple Mail sign in through their visible fixture windows; Messages keeps its stub. After the Apple
      // Mail Disconnect the Apple Account is still signed in in Brief's browser, so Apple Notes connects it from the
      // signed-in chooser, with no window.
      const running = app;
      // Gmail: an Inbox message with 2 files (a text file and a photo), so the reader lists files that need no PDF
      // preview.
      if (source === 'gmail')
        await connectGoogleFixture(running, page, dir, undefined, {
          beforeSignIn: () =>
            addGmailMessages(running, [
              {
                id: '18c00000000007a1',
                from: '"Ana Silva" <ana@example.com>',
                subject: 'Files for the reader',
                text: 'Two files for the reader.\n',
                minutesAgo: 10,
                labelIds: ['INBOX'],
                files: [
                  fixtureFile('notes.txt', 'text/plain', 'Reader notes\n'),
                  fixtureFile('photo.png', 'image/png', readFileSync('src/connectors/testing/media/photo.png')),
                ],
              },
            ]),
        });
      else if (source === 'apple-mail' || source === 'apple-notes') {
        const result =
          source === 'apple-mail'
            ? await connectAppleFixture(running, page, dir, source)
            : await page.evaluate(
                (o) => window.brief.connectConnector(o.source, { accountKey: o.key, chooseSignedIn: true }),
                { source, key: APPLE_FIXTURE_EMAIL },
              );
        expect(result.status, result.error).toBe('connected');
        await holdAppleCalendarBack(page, dir, source);
      } else await page.evaluate((id) => window.brief.connectConnector(id), source);
      await expect
        .poll(
          () =>
            page.evaluate(
              async (id) =>
                (await window.brief.inspectionSummaries())
                  .filter((s) => s.source === id)
                  .reduce((n, s) => n + s.count, 0),
              source,
            ),
          { timeout: 60000 },
        )
        .toBeGreaterThan(0);
      await expect
        .poll(
          () =>
            page.evaluate(
              async (id) =>
                (await window.brief.inspectionSummaries())
                  .filter((s) => s.source === id && s.count > 0)
                  .every((s) => s.phase === 'complete'),
              source,
            ),
          { timeout: 60000 },
        )
        .toBe(true);
      // Import completion precedes Gmail's separate attachment queue. Keep must
      // happen after those real fixture bytes are ready, rather than cancel them.
      if (source === 'gmail')
        await expect
          .poll(
            () =>
              page.evaluate(async () =>
                (await window.brief.inspectionSummaries())
                  .filter((s) => s.source === 'gmail' && s.count > 0)
                  .every((s) => s.pendingAttachments === 0),
              ),
            { timeout: 60000 },
          )
          .toBe(true);
      await page.evaluate(async (id) => {
        const accounts = (await window.brief.inspectionSummaries()).filter((s) => s.source === id && s.accountId);
        for (const account of accounts)
          await window.brief.disconnectConnector(id, { retention: 'keep', accountId: account.accountId! });
      }, source);
    }
    // A live Obsidian note reads as Markdown (preserve-source-formatting D2); it is retained like the others.
    await openSettings(page, 'obsidian');
    await page.getByTestId('add-obsidian-vault').click();
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const rows = (await window.brief.inspectionSummaries()).filter(
              (s) => s.source === 'obsidian' && s.count > 0,
            );
            return rows.length > 0 && rows.every((s) => s.phase === 'complete');
          }),
        { timeout: 60000 },
      )
      .toBe(true);
    await page.evaluate(async () => {
      const accounts = (await window.brief.inspectionSummaries()).filter((s) => s.source === 'obsidian' && s.accountId);
      for (const account of accounts)
        await window.brief.disconnectConnector('obsidian', { retention: 'keep', accountId: account.accountId! });
    });
    await app.close();
    app = undefined;
    const db = new Database(join(dir, 'brief.db'));
    let unavailableId = '';
    let noteId = '';
    const records: Array<{ source: (typeof sources)[number]; id: string; account: string }> = [];
    try {
      for (const source of sources) {
        const eligible =
          source === 'gmail'
            ? "WHERE EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='INBOX')"
            : source === 'apple-mail'
              ? "WHERE lower(mailbox_key) LIKE '%/inbox'"
              : source === 'imessage'
                ? "WHERE direction='incoming'"
                : '';
        const row = db
          .prepare(
            `SELECT record_id,account_id FROM ${tables[source]} ${eligible} ORDER BY ${source === 'gmail' ? '(SELECT count(*) FROM gmail_attachments a WHERE a.record_id=gmail_messages.record_id) DESC, ' : ''}timestamp DESC,record_id DESC LIMIT 1`,
          )
          .get() as { record_id: string; account_id: string };
        db.prepare(`UPDATE ${tables[source]} SET normalized_body=?,normalized_status='partial' WHERE record_id=?`).run(
          rich,
          row.record_id,
        );
        // A plain-text mail body shows as typed in the source-body viewer; an HTML body shows in its original view
        // (native-email-rendering), so the rich Markdown reading is checked on the Obsidian note below.
        if (source === 'gmail' || source === 'apple-mail')
          db.prepare(`UPDATE ${tables[source]} SET body_format='text' WHERE record_id=?`).run(row.record_id);
        records.push({ source, id: row.record_id, account: row.account_id });
      }
      noteId = (
        db
          .prepare(
            'SELECT record_id FROM obsidian_notes WHERE removed_at IS NULL ORDER BY timestamp DESC,record_id DESC',
          )
          .get() as { record_id: string }
      ).record_id;
      db.prepare("UPDATE obsidian_notes SET normalized_body=?,normalized_status='partial' WHERE record_id=?").run(
        rich,
        noteId,
      );
      unavailableId = (
        db.prepare('SELECT record_id FROM gmail_messages WHERE record_id<>? LIMIT 1').get(records[0]!.id) as {
          record_id: string;
        }
      ).record_id;
      db.prepare("UPDATE gmail_messages SET normalized_status='not-downloaded' WHERE record_id=?").run(unavailableId);
      const at = Date.now();
      db.prepare(
        "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('markdown-chat','Markdown reading',?,?,'markdown-a')",
      ).run(at, at);
      db.prepare(
        "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('markdown-u','markdown-chat',NULL,0,'user','Read this','complete',?,?),('markdown-a','markdown-chat','markdown-u',1,'assistant',?,'complete',?,?)",
      ).run(at, at, rich + '\n\nEvidence {{cite:content:' + records[0]!.id + '}}', at, at);
      db.prepare(
        "INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,sent_as) VALUES('markdown-copy','markdown-chat','markdown-a',?,'gmail','work','Frozen evidence',?, ?,?,'retrieval',?,'snippet')",
      ).run(
        records[0]!.id,
        at,
        JSON.stringify({
          bodyStatus: 'partial',
          metadataLines: [],
          participants: [],
          threadId: null,
          deepLink: null,
          topics: [],
        }),
        rich,
        at,
      );
    } finally {
      db.close();
    }
    app = await launchStockElectron(dir, env);
    page = await app.firstWindow();
    observed = page;
    await page.waitForFunction(() => !!window.brief);
    // Preserve the actual IPC failure when a virtualized Inbox reader cannot open.
    // These are owned acquisition fixtures; no private-profile diagnostics run here.
    await app.evaluate(({ ipcMain }) => {
      const errors: Array<{ channel: string; error: string }> = [];
      (globalThis as unknown as { markdownInboxErrors: typeof errors }).markdownInboxErrors = errors;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      for (const channel of [
        'brief:resolveInboxConversationTarget',
        'brief:inboxEmailHistory',
        'brief:inspectInboxContext',
      ]) {
        const original = handlers.get(channel)!;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (...args) => {
          try {
            return await original(...args);
          } catch (error) {
            errors.push({ channel, error: String(error) });
            throw error;
          }
        });
      }
    });
    const remote: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('https://remote.invalid')) remote.push(request.url());
    });
    await page.setViewportSize({ width: 860, height: 900 });
    for (const row of records) {
      await page.evaluate((id) => {
        location.hash = `/content/${encodeURIComponent(id)}`;
      }, row.id);
      await expect(page.getByTestId('content-body-notice-partial')).toBeVisible();
      // A plain-text body: the Markdown characters show as typed (preserve-source-formatting).
      await literalShape(page.getByTestId('content-body-md').locator('.markdown-viewer'), false);
      const full = await page.locator('.markdown-viewer').innerText();
      // A file's Reveal is a button, or the item of its chip's File actions menu (MailAttachmentChips): count the
      // controls that lead to it. The Gmail message's 2 files list once the reader has read their downloads.
      if (row.source === 'gmail') await expect.poll(() => fileControls(page).count(), { timeout: 15_000 }).toBe(2);
      const attachmentButtons = await fileControls(page).count();
      if (row.source === 'apple-notes') continue; // Notes have a Content reader, not an Inbox scope.
      await page.evaluate(({ source, account, id }) => {
        location.hash = `/inbox?source=${source}&account=${encodeURIComponent(account)}&record=${encodeURIComponent(id)}`;
      }, row);
      await expect(page.getByTestId('content-body-notice-partial')).toBeVisible();
      await expect(page.getByTestId('inbox-close-reader')).toBeVisible();
      const inboxMarkdown = page.locator('.markdown-viewer').filter({ hasText: '# Reader heading' });
      await literalShape(inboxMarkdown, false);
      const visible = await inboxMarkdown.innerText();
      if (row.source === 'imessage') {
        expect(full.startsWith(visible)).toBe(true);
        await expect(page.getByText('Long message abbreviated.')).toBeVisible();
        await expect(page.getByRole('link', { name: 'Open full record', exact: true })).toBeVisible();
      } else expect(visible).toBe(full);
      const selectedReader =
        row.source === 'imessage'
          ? page.locator(`[data-chat-record="${row.id}"]`)
          : page.locator(`[data-inbox-email="${row.id}"]`);
      await expect(fileControls(selectedReader)).toHaveCount(attachmentButtons);
      await expect(page.getByTestId('inbox-close-reader')).toBeVisible();
      // Entry through the actual retained record button uses that same reader.
      const target = await stableInboxRead(() =>
        page.evaluate(
          ({ source, id }) => window.brief.resolveInboxConversationTarget({ scope: { source }, recordId: id }),
          row as { source: 'gmail' | 'apple-mail' | 'imessage'; id: string },
        ),
      );
      expect(target).toBeTruthy();
      await page.getByTestId('inbox-close-reader').click();
      const index = await page
        .getByTestId('inbox-row')
        .evaluateAll(
          (buttons, key) => buttons.findIndex((button) => button.getAttribute('data-inbox-record') === key),
          target!.key,
        );
      expect(index).toBeGreaterThanOrEqual(0);
      let newest: string | null = null;
      await expect
        .poll(async () => {
          try {
            newest = await page.evaluate(
              async ({ source, key }) =>
                (await window.brief.listInboxConversations({ source, limit: 50 })).rows.find((r) => r.key === key)!
                  .targetId,
              { source: row.source as 'gmail' | 'apple-mail' | 'imessage', key: target!.key },
            );
            return newest;
          } catch (error) {
            if (/inbox-conversations-changed/.test(String(error))) return null;
            throw error;
          }
        })
        .not.toBeNull();
      await page.getByTestId('inbox-row').nth(index).click();
      await expect
        .poll(() => page.evaluate(() => new URLSearchParams(location.hash.split('?')[1]).get('record')))
        .toBe(newest);
      await expect(page.getByTestId('inbox-attention-marker').first()).toBeVisible();
    }
    if (process.platform !== 'win32') {
      await page.evaluate(
        (id) => {
          location.hash = `/inbox?source=apple-notes&record=${encodeURIComponent(id)}`;
        },
        records.find((row) => row.source === 'apple-notes')!.id,
      );
      await expect.poll(() => page.evaluate(() => location.hash)).toContain('#/content/');
    }
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, unavailableId);
    await expect(page.getByTestId('content-body-notice-not-downloaded')).toBeVisible();
    await expect(page.getByTestId('content-body-md')).toHaveCount(0);
    const row = records[0]!;
    const routes = {
      Content: `/content/${encodeURIComponent(noteId)}`,
      Inbox: `/inbox?source=gmail&account=${encodeURIComponent(row.account)}&record=${encodeURIComponent(row.id)}`,
      Saved: '/ask/markdown-chat/sources/markdown-copy',
      Ask: '/ask/markdown-chat',
    };
    for (const appearance of ['light', 'dark'] as const) {
      await page.evaluate(() => {
        location.hash = '/settings/general';
      });
      // Screenshot capture restores Playwright's viewport metrics. Reset
      // native zoom after navigation, which can restore the route's zoom.
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setContentSize(860, 900);
        window.webContents.setZoomFactor(1);
      });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(860);
      // Keyboard, not a pointer click: after the previous pass's setZoomFactor(2) under the viewport emulation,
      // Playwright's pointer events can land at a stale zoom's coordinates (on <html>) and the click never ends;
      // the segmented control's keyboard activation is the same user choice.
      const option = page.getByTestId(`appearance-${appearance}`);
      await option.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', appearance);
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setContentSize(860, 900);
        window.webContents.setZoomFactor(2);
      });
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(430);
      for (const [name, route] of Object.entries(routes)) {
        await page.evaluate((path) => {
          location.hash = path;
        }, route);
        if (name === 'Inbox') {
          // The outgoing Content reader contains the same heading. Wait for
          // the new route owner before checking its body or focusing controls.
          await expect(page.getByTestId('inbox-conversation-reader')).toBeVisible();
          const retry = page.getByRole('button', { name: 'Retry', exact: true });
          const inboxBody = page.getByTestId('inbox-conversation-reader').locator('.markdown-viewer');
          await expect.poll(async () => (await inboxBody.count()) > 0 || (await retry.isVisible())).toBe(true);
          if (await retry.isVisible()) {
            // A fresh read has a bounded retry budget. Exercise its truthful
            // recovery only after a captured concurrent-generation rejection;
            // missing records, SQL errors and other failures remain failures.
            const errors = await app.evaluate(
              () =>
                (globalThis as unknown as { markdownInboxErrors: Array<{ channel: string; error: string }> })
                  .markdownInboxErrors,
            );
            const failure = errors.filter((error) => error.channel === 'brief:inboxEmailHistory').at(-1);
            expect(failure).toBeTruthy();
            expect(failure?.error).toMatch(/inbox-conversations-changed/);
            await retry.click();
          }
        }
        // Reapply native 200% after each capture, as in the shared-shell
        // acceptance. Every presentation must actually run at compact zoom.
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(430);
        // The Inbox shows the plain-text mail; Content (the Obsidian note), Saved and Ask read Markdown.
        if (name === 'Inbox')
          await literalShape(page.locator('.markdown-viewer:visible').filter({ hasText: '# Reader heading' }).first());
        else await bodyShape(page, name === 'Content');
        await page.locator('.markdown-viewer').first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`${name}-${appearance}-zoom200.png`) });
      }
    }
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1);
    });
    await page.evaluate(() => {
      location.hash = '/ask/markdown-chat';
    });
    await expect(page.locator('a.citation-chip')).toHaveCount(1);
    await page.locator('a.citation-chip').click();
    await page.getByRole('link', { name: 'View saved copy' }).click();
    await expect(page.getByTestId('saved-source-sent-as')).toContainText('only this snippet');
    // Refuse the OS open in this owned process: real keyboard activation traverses IPC and shows its failure toast.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {
        throw Error('owned Markdown acceptance refusal');
      };
    });
    const link = page.getByRole('button', { name: 'safe', exact: true });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Could not open https://example.com/markdown', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toContain('/sources/markdown-copy');
    expect(remote).toEqual([]);
    expect((await page.evaluate(() => window.brief.getChat('markdown-chat')))?.messages).toHaveLength(2);
  } catch (error) {
    if (app)
      await testInfo.attach('reader-ipc-errors', {
        body: JSON.stringify(
          await app.evaluate(() => (globalThis as unknown as { markdownInboxErrors: unknown }).markdownInboxErrors),
        ),
        contentType: 'application/json',
      });
    if (observed) {
      await observed.screenshot({ path: testInfo.outputPath('reader-selection-failure.png') });
      await testInfo.attach('reader-selection-state', {
        body: JSON.stringify(
          await observed.evaluate(() => ({
            hash: location.hash,
            alerts: [...document.querySelectorAll('[role=alert]')].map((el) => el.textContent),
            status: [...document.querySelectorAll('.inbox-context-coverage')].map((el) => el.textContent),
            rows: [...document.querySelectorAll('[data-inbox-email],[data-inbox-message]')].map(
              (el) => el.getAttribute('data-inbox-email') ?? el.getAttribute('data-inbox-message'),
            ),
          })),
        ),
        contentType: 'application/json',
      });
    }
    throw error;
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

import { emailActions } from './helpers/inbox';
/** Cross-host reader acceptance over an owned Gmail fixture profile. */
import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

test('outgoing reader Markdown and reactions remain legible in both appearances', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-reader-contrast-'));
  const app = await launchServices(profile, {});
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate((appearance) => {
        localStorage.setItem('brief.appearance', appearance);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, colorScheme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      for (const source of ['whatsapp', 'imessage', 'slack'] as const) {
        const contrasts = await page.evaluate((chatSource) => {
          const probe = document.createElement('article');
          probe.className = `chat-message chat-message--${chatSource} chat-message--outgoing`;
          probe.innerHTML = `<div class="chat-message__bubble"><div class="markdown-viewer">
          <p>Text <a href="#">link</a> <code>inline code</code></p><pre><code>code block</code></pre>
          <table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>Cell</td></tr></tbody></table>
          </div><ul class="chat-reactions"><li>👍 Me</li></ul>
          <section><h2>Attachments</h2><ul class="content-inspector__attachments"><li>
          <span><button class="reader-attachment">file.pdf</button></span><span>application/pdf · copied</span>
          </li></ul></section></div>`;
          document.querySelector('.brief-theme')!.append(probe);
          const luminance = (color: string) => {
            const rgb = color
              .match(/[\d.]+/g)!
              .slice(0, 3)
              .map(Number)
              .map((v) => {
                const s = v / 255;
                return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
              });
            return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
          };
          const results = [
            ...probe.querySelectorAll(
              'p, a, code, th, td, .chat-reactions li, .content-inspector__attachments li > span',
            ),
          ].map((node) => {
            let background = node as Element;
            while (background.parentElement && getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)')
              background = background.parentElement;
            const ink = luminance(getComputedStyle(node).color);
            const paper = luminance(getComputedStyle(background).backgroundColor);
            return { tag: node.tagName, ratio: (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05) };
          });
          probe.remove();
          return results;
        }, source);
        expect(contrasts.length).toBeGreaterThan(5);
        for (const item of contrasts)
          expect(item.ratio, `${source} ${colorScheme} ${item.tag}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('the same mail record keeps title, exact actions and safe layout in Content and Inbox', async ({}, info) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-reader-design-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(profile, 'absent-notes'),
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    expect((await page.evaluate(() => window.brief.connectConnector('gmail'))).status).toBe('connected');
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.brief.inspectionSummaries()).find((row) => row.source === 'gmail')?.count,
        ),
      )
      .toBe(6);
    const first = await page.evaluate(
      async () => (await window.brief.listInboxConversations({ source: 'gmail', limit: 50 })).rows[0],
    );
    expect(first).toBeDefined();
    const id = first!.targetId;
    const detail = await page.evaluate((recordId) => window.brief.inspectContent(recordId), id);
    expect(detail?.title).toBeTruthy();
    const title = detail!.title!;

    await page.evaluate((recordId) => {
      location.hash = `/content/${encodeURIComponent(recordId)}`;
    }, id);
    const content = page.getByTestId('content-detail');
    await expect(content.getByRole('heading', { name: title })).toBeVisible();
    await expect(
      content.locator('.mail-message-actions').getByRole('button', { name: 'Mark unread' }).first(),
    ).toBeAttached();
    await info.attach('content-reader-layout', {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });

    const remoteRequests: string[] = [];
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) remoteRequests.push(request.url());
    });
    await page.evaluate((recordId) => {
      location.hash = `/inbox?source=gmail&record=${encodeURIComponent(recordId)}`;
    }, id);
    const frame = page.getByTestId('conversation-reader-frame');
    await expect(frame.locator('.reader-pane-title')).toHaveText(title);
    await expect(frame.locator('.content-detail__subject')).toHaveCount(0);
    await expect(frame.locator('[data-testid="inbox-toggle-read"]')).toHaveCount(0);
    await expect(
      frame.locator('.brief-inbox__reader-head').getByRole('button', { name: /Previous|Next|Latest/ }),
    ).toHaveCount(0);
    const message = frame.locator(`[data-inbox-email="${id}"]`);
    const actions = emailActions(page, id);
    const star = actions.getByRole('button', { name: 'Star', exact: true });
    // The functional exact-message star; Gmail's syncs to STARRED (WS-03 PR4), so an unstarred one names no status.
    await expect(star).toBeEnabled();
    await expect(star).not.toHaveAttribute('aria-disabled');
    await expect(star).toHaveAttribute('title', /^Star(red)? \(S\)( · Synced)?$/);
    // The toolbar Reply is a working action: it targets the reader's reply box (improve-inbox-reply-composers D2).
    const toolbarReply = actions.getByRole('button', { name: 'Reply', exact: true }).first();
    await expect(toolbarReply).toBeEnabled();
    await expect(toolbarReply).not.toHaveAttribute('aria-disabled');
    await message.locator('.mail-reader__body').hover();
    await expect(message.locator('.inbox-email__header')).toHaveCount(0);
    await expect(actions).toBeInViewport();
    await message.locator('.mail-reader__body').hover();
    await actions.getByRole('button', { name: 'Show more' }).click();
    await expect(page.getByText('Future mail actions · Placeholders')).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Archive' })).toBeDisabled();
    await page.keyboard.press('Escape');
    expect(remoteRequests).toEqual([]);
    await actions.getByRole('button', { name: 'Mark unread' }).first().click();
    await expect
      .poll(() => {
        const db = new Database(join(profile, 'brief.db'), { readonly: true });
        try {
          return db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(id);
        } finally {
          db.close();
        }
      })
      .toBe(0);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    await page.setViewportSize({ width: 800, height: 960 });
    await expect(frame.getByRole('button', { name: 'Close reader' })).toBeInViewport();
    await expect(actions.getByRole('button', { name: 'Mark unread' }).first()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await info.attach('compact-reader-layout', {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'system');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    await expect(frame.locator('.reader-pane-title')).toHaveText(title);
    await info.attach('dark-reader-layout', {
      body: await page.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await frame.getByRole('button', { name: 'Close reader' }).click();
    await expect(frame.getByRole('button', { name: 'Close reader' })).toHaveCount(0);
    await expect(frame.getByTestId('inbox-conversation-reader')).toHaveCount(0);
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

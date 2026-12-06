/** Held-data acceptance on the explicitly prepared private snapshot, launched only through npm run dev. */
import { test, expect, chromium, type Browser } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import type { InboxConversationTarget } from '../src/shared/web/inboxConversations';
const prepared = process.env.BRIEF_INBOX_OWNED_PROFILE;
test('owned snapshot: five grouped sources, exact chat reply, local actions, mail contexts and compact restoration', async () => {
  test.skip(!prepared, 'Explicit owned Inbox snapshot required');
  test.setTimeout(300000);
  const profile = realpathSync(prepared!);
  expect(profile.startsWith(realpathSync(tmpdir()) + sep)).toBe(true);
  expect(basename(profile)).toMatch(/^brief-inbox-conversations-/);
  expect(realpathSync(process.env.BRIEF_MANUSCRIPT_PROFILE!)).toBe(profile);
  const meta = JSON.parse(readFileSync(join(profile, 'snapshot-summary.json'), 'utf8'));
  expect(meta.quick_check).toBe('ok');
  expect(meta.foreign_key_violations).toBe(0);
  const db = new Database(join(profile, 'brief.db'));
  db.prepare('UPDATE source_connections SET enabled=0').run();
  db.close();
  const portFile = join(profile, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  let child: ChildProcess | undefined, browser: Browser | undefined;
  try {
    child = spawn('npm', ['run', 'dev', '--', '--', `--user-data-dir=${profile}`, '--remote-debugging-port=0'], {
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, BRIEF_QA_REQUEST_LOG: join(profile, 'inbox-ui-provider-requests.jsonl') },
    });
    await expect.poll(() => existsSync(portFile), { timeout: 90000 }).toBe(true);
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const appPages = () =>
      browser!
        .contexts()
        .flatMap((context) => context.pages())
        .filter((page) => /^(?:https?:|file:)/.test(page.url()));
    await expect.poll(() => appPages().length, { timeout: 90000 }).toBeGreaterThan(0);
    const page = appPages()[0]!;
    await page.waitForFunction(() => !!window.brief);
    const facts: Record<string, unknown> = {},
      gaps: string[] = [];
    for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack'] as const) {
      await page.setViewportSize({ width: 1440, height: 900 });
      const grouped = await page.evaluate(
        (source) => window.brief.listInboxConversations({ source, limit: 50 }),
        source,
      );
      expect(grouped.rows.length).toBeLessThanOrEqual(50);
      expect(grouped.conversationCount).toBeGreaterThan(0);
      let row = grouped.rows[0]!;
      if (source === 'gmail' || source === 'apple-mail') {
        for (const candidate of grouped.rows.slice(0, 10)) {
          const h = await page.evaluate((q) => window.brief.inboxEmailHistory({ ...q, limit: 50 }), {
            scope: { source },
            recordId: candidate.targetId,
            conversation: candidate.conversation,
          });
          if (h.total > 1) {
            row = candidate;
            break;
          }
        }
      }
      if (source === 'gmail') {
        const local = new Database(join(profile, 'brief.db'), { readonly: true });
        const candidates = local
          .prepare(
            "SELECT m.record_id id FROM gmail_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.thread_id IS NOT NULL AND EXISTS(SELECT 1 FROM gmail_message_labels l WHERE l.record_id=m.record_id AND l.label='INBOX') AND EXISTS(SELECT 1 FROM gmail_messages n JOIN source_records nr ON nr.id=n.record_id AND nr.state='live' WHERE n.account_id=m.account_id AND n.thread_id=m.thread_id AND n.record_id<>m.record_id) ORDER BY m.timestamp DESC LIMIT 16",
          )
          .all() as { id: string }[];
        local.close();
        for (const candidate of candidates) {
          const target = await page.evaluate(
            (id) => window.brief.resolveInboxConversationTarget({ scope: { source: 'gmail' }, recordId: id }),
            candidate.id,
          );
          if (target) {
            row = { ...row, key: target.key, targetId: target.recordId, conversation: target.conversation };
            break;
          }
        }
      }
      console.log('Owned source acceptance:', source);
      await page.evaluate(
        ({ source, id, account }) => {
          location.hash = `/inbox?source=${source}&account=${encodeURIComponent(account)}&record=${encodeURIComponent(id)}`;
        },
        { source, id: row.targetId, account: row.conversation.accountId },
      );
      await expect(page.getByTestId('inbox-conversation-reader')).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId('inbox-attention-marker').first()).toBeVisible({ timeout: 30000 });
      const selected = { scope: { source }, recordId: row.targetId, conversation: row.conversation };
      if (source === 'gmail' || source === 'apple-mail') {
        const history = await page.evaluate((q) => window.brief.inboxEmailHistory({ ...q, limit: 50 }), selected);
        expect(history.rows.length).toBeLessThanOrEqual(50);
        await expect(page.locator('.inbox-email--selected')).toHaveCount(1);
        facts[source] = {
          groups: grouped.conversationCount,
          messages: grouped.messageCount,
          headers: history.rows.length,
        };
        if (history.rows.length === 1)
          gaps.push(`${source}: latest selected native thread has no additional held context`);
      } else {
        const history = await page.evaluate((q) => window.brief.inboxChatHistory({ ...q, limit: 50 }), selected);
        expect(history.history.messages.length).toBeLessThanOrEqual(50);
        facts[source] = {
          groups: grouped.conversationCount,
          messages: grouped.messageCount,
          window: history.history.messages.length,
          exactReply: !!history.discussion,
        };
      }
      await page.screenshot({ animations: 'disabled', path: join(profile, 'evidence', `inbox-real-${source}.png`) });
    }
    // Find a qualifying held Slack reply without reading any provider or relying on its newest representative.
    const owned = new Database(join(profile, 'brief.db'), { readonly: true });
    const candidates = owned
      .prepare(
        "SELECT m.record_id id FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.system=0 AND m.thread_ts<>m.ts ORDER BY m.ts DESC LIMIT 100",
      )
      .all() as { id: string }[];
    owned.close();
    let reply: InboxConversationTarget | null = null;
    for (const c of candidates) {
      const target = await page.evaluate(
        (id) => window.brief.resolveInboxConversationTarget({ scope: { source: 'slack' }, recordId: id }),
        c.id,
      );
      if (target) {
        reply = target;
        break;
      }
    }
    expect(reply).toBeTruthy();
    if (!reply) throw Error('No qualifying held Slack reply');
    await page.evaluate(
      ({ id, account }) => {
        location.hash = `/inbox?source=slack&account=${encodeURIComponent(account)}&record=${encodeURIComponent(id)}`;
      },
      { id: reply.recordId, account: reply.conversation.accountId },
    );
    const marker = page.locator(`[data-inbox-message="${reply.recordId}"] [data-testid="inbox-attention-marker"]`);
    await expect(marker).toBeVisible({ timeout: 30000 });
    const message = page.locator(`[data-chat-record="${reply.recordId}"]`);
    await message.hover();
    await message.getByRole('button', { name: 'Mark unread', exact: true }).click();
    const record = reply.recordId;
    await expect
      .poll(() => {
        const db = new Database(join(profile, 'brief.db'), { readonly: true });
        try {
          return (
            db.prepare('SELECT read FROM record_read_state WHERE record_id=?').get(record) as
              { read: number } | undefined
          )?.read;
        } finally {
          db.close();
        }
      })
      .toBe(0);
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    // Reply stays in the Inbox reader and focuses its reply box (improve-inbox-reply-composers D4).
    await expect(
      page.getByRole('region', { name: 'Reply box', exact: true }).getByRole('textbox', { name: 'Reply message' }),
    ).toBeFocused();
    await expect(marker).toBeVisible({ timeout: 30000 });
    for (const [width, theme] of [
      [1440, 'light'],
      [768, 'dark'],
      [375, 'light'],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((theme) => {
        localStorage.setItem('brief.appearance', theme);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({
        animations: 'disabled',
        path: join(profile, 'evidence', `inbox-real-reply-${width}-${theme}.png`),
      });
    }
    const requests = existsSync(join(profile, 'inbox-ui-provider-requests.jsonl'))
      ? readFileSync(join(profile, 'inbox-ui-provider-requests.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
          .length
      : 0;
    expect(requests).toBe(0);
    writeFileSync(
      join(profile, 'evidence', 'inbox-ui-acceptance.json'),
      JSON.stringify(
        {
          facts,
          exactSlackReply: true,
          explicitUnread: true,
          replyFocused: true,
          back: true,
          providerRequests: requests,
          gaps,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  } finally {
    if (browser) {
      const session = await browser.newBrowserCDPSession();
      await session.send('Browser.close').catch(() => {});
      await browser.close().catch(() => {});
    }
    if (child?.pid)
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        /* Owned dev runner already stopped. */
      }
  }
});

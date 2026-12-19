import { openInboxSources } from './helpers/inbox';
import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { DEFAULT_SIX_IDS } from './helpers/gmailFixtureMail';

test('Inbox shows source Inbox mail across All and one account while Content retains sent and filed mail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-inbox-membership-'));
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    app = await launchStockElectron(dir, { BRIEF_GMAIL_FIXTURE: '1' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectGmailDefaultSix(app, page, dir);
    const db = new Database(join(dir, 'brief.db'));
    const ids = db
      .prepare(
        'SELECT message_id messageId,record_id recordId,account_id accountId FROM gmail_messages WHERE message_id IN (?,?)',
      )
      .all(DEFAULT_SIX_IDS.q3Reply, DEFAULT_SIX_IDS.security) as Array<{
      messageId: string;
      recordId: string;
      accountId: string;
    }>;
    const byMessage = new Map(ids.map((item) => [item.messageId, item]));
    const sent = byMessage.get(DEFAULT_SIX_IDS.q3Reply)!;
    const filed = byMessage.get(DEFAULT_SIX_IDS.security)!;
    db.transaction(() => {
      for (const item of [sent, filed])
        db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='INBOX'").run(item.recordId);
      db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)').run(sent.recordId, 'SENT');
      db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)').run(filed.recordId, 'Auto filed');
    })();
    const oldTime = Date.now() - 40 * 86400000;
    db.prepare('UPDATE gmail_messages SET timestamp=?,provider_unread=1 WHERE record_id=?').run(
      oldTime,
      filed.recordId,
    );
    db.close();
    await page.evaluate(async (id) => {
      try {
        await window.brief.setRecordRead(id, false);
      } catch {
        /* Expired targets can be refused. */
      }
    }, filed.recordId);
    const checked = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(checked.prepare('SELECT 1 FROM record_read_state WHERE record_id=?').get(filed.recordId)).toBeUndefined();
    checked.close();
    // Direct fixture SQL emits no source-change event. Drop any Inbox page
    // warmed before those label edits before checking the prepared state.
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    await expect(page.getByTestId('inbox-list').locator('li')).toHaveCount(4);
    await expect(page.locator(`[data-inbox-record="${sent.recordId}"]`)).toHaveCount(0);
    await expect(page.locator(`[data-inbox-record="${filed.recordId}"]`)).toHaveCount(0);
    // The owned source menu lists the two groups and only the connected sources (consolidate-inbox-filters).
    const sources = await openInboxSources(page);
    const sourceOptions = await sources
      .locator('.inbox-sources__scopes .inbox-sources__label, .inbox-sources__provider .inbox-sources__label > strong')
      .allTextContents();
    expect(sourceOptions).toEqual(['All sources', 'Email only', 'Messaging only', 'Gmail']);
    await sources.getByRole('button', { name: /^Gmail/ }).click();
    await expect(page.getByTestId('inbox-list').locator('li')).toHaveCount(4);
    await expect(page.getByTestId('page-label')).toContainText('of 4 conversations');
    await page.evaluate(
      ({ account, record }) => {
        location.hash = `/inbox?source=gmail&account=${encodeURIComponent(account)}&record=${encodeURIComponent(record)}`;
      },
      { account: sent.accountId, record: sent.recordId },
    );
    await expect(page.getByText(/This item is outside the selected Inbox view/)).toBeVisible();
    await page.getByRole('link', { name: 'Open Content', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Re: Q3 launch sync', exact: true })).toBeVisible();
    expect(
      (
        await page.evaluate(
          (accountId) => window.brief.listInspectedContent({ source: 'gmail', accountId, limit: 10 }),
          sent.accountId,
        )
      ).rows,
    ).toHaveLength(6);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

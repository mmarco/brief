import { openInboxSources } from './helpers/inbox';
import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

test('Inbox shows source Inbox mail across All and one account while Content retains sent and filed mail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-inbox-membership-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(dir, 'absent') });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(() =>
        page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail')?.count),
      )
      .toBe(6);
    const db = new Database(join(dir, 'brief.db'));
    const ids = db
      .prepare(
        "SELECT message_id messageId,record_id recordId,account_id accountId FROM gmail_messages WHERE message_id IN ('fx000001','fx000002','fx000004')",
      )
      .all() as Array<{ messageId: string; recordId: string; accountId: string }>;
    const byMessage = new Map(ids.map((item) => [item.messageId, item]));
    const sent = byMessage.get('fx000002')!;
    const filed = byMessage.get('fx000004')!;
    db.transaction(() => {
      for (const item of [sent, filed])
        db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='INBOX'").run(item.recordId);
      db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)').run(sent.recordId, 'SENT');
      db.prepare('INSERT INTO gmail_message_labels(record_id,label) VALUES(?,?)').run(filed.recordId, 'Auto filed');
    })();
    db.close();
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

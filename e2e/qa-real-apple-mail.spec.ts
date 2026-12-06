/** Read-only Apple Mail check through the unchanged shared dev bundle and an isolated Brief profile. */
import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

test('real Apple Mail membership agrees with retained Content after a source check', async () => {
  test.skip(process.env.BRIEF_APPLE_MAIL_QA !== '1', 'Set BRIEF_APPLE_MAIL_QA=1 for a read-only real Mail store check');
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-mail-inbox-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const result = await page.evaluate(() => window.brief.connectConnector('apple-mail', { backfillDays: 7 }));
    expect(result.status, result.error).toBe('connected');
    const summaries = (await page.evaluate(() => window.brief.inspectionSummaries())).filter(
      (row) => row.source === 'apple-mail' && row.accountId,
    );
    expect(summaries.length).toBeGreaterThan(0);
    const counts = (await page.evaluate(() => window.brief.inboxAccountCounts())).filter(
      (row) => row.source === 'apple-mail',
    );
    expect(counts).toHaveLength(summaries.length);
    const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
    try {
      expect(db.pragma('foreign_key_check')).toEqual([]);
      for (const summary of summaries) {
        const eligible = counts.find((row) => row.accountId === summary.accountId)!;
        expect(eligible).toBeDefined();
        expect(eligible.count).toBeLessThanOrEqual(summary.count);
        const pageRows = await page.evaluate(
          (accountId) => window.brief.listInboxSource({ source: 'apple-mail', accountId, limit: 5 }),
          summary.accountId!,
        );
        expect(pageRows.rows.length).toBeLessThanOrEqual(eligible.count);
        expect(pageRows.rows.every((row) => row.accountId === summary.accountId)).toBe(true);
      }
    } finally {
      db.close();
    }
    // No Mail title, sender, path or identifier is logged; the original store is never changed.
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

test('real Apple Notes read-only import uses the shared bundle and isolated Brief profile', async () => {
  test.skip(
    process.env.BRIEF_APPLE_NOTES_QA !== '1',
    'Set BRIEF_APPLE_NOTES_QA=1 for a read-only local NoteStore check',
  );
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-notes-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const before = await page.evaluate(() => window.brief.inspectionSummaries());
    expect(before.find((s) => s.source === 'apple-notes')).toMatchObject({ count: 0, phase: 'not-imported' });
    const state = await page.evaluate(() => window.brief.connectConnector('apple-notes'));
    expect(state.status, state.error).toBe('connected');
    const summaries = (await page.evaluate(() => window.brief.inspectionSummaries())).filter(
      (s) => s.source === 'apple-notes',
    );
    expect(summaries.length).toBeGreaterThan(0);
    expect(summaries.every((s) => s.phase === 'complete' && s.enabled)).toBe(true);
    expect(summaries.reduce((n, s) => n + s.count, 0)).toBeGreaterThan(0);
    const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
    try {
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
    const selected = summaries[0]!;
    const beforeOthers = summaries.filter((s) => s.accountId !== selected.accountId).reduce((n, s) => n + s.count, 0);
    const kept = await page.evaluate(
      (id) => window.brief.disconnectConnector('apple-notes', { retention: 'keep', accountId: id }),
      selected.accountId,
    );
    expect(kept.status).toBe(summaries.length > 1 ? 'connected' : 'not-connected');
    const afterKeep = (await page.evaluate(() => window.brief.inspectionSummaries())).filter(
      (s) => s.source === 'apple-notes',
    );
    expect(afterKeep.find((s) => s.accountId === selected.accountId)).toMatchObject({
      count: selected.count,
      enabled: false,
    });
    expect(afterKeep.filter((s) => s.accountId !== selected.accountId).reduce((n, s) => n + s.count, 0)).toBe(
      beforeOthers,
    );
    const deleted = await page.evaluate(
      (id) => window.brief.deleteSourceData('apple-notes', { accountId: id }),
      selected.accountId,
    );
    expect(deleted.cleanup).toBeNull();
    const afterDelete = (await page.evaluate(() => window.brief.inspectionSummaries())).filter(
      (s) => s.source === 'apple-notes',
    );
    expect(afterDelete.find((s) => s.accountId === selected.accountId)?.count).toBe(0);
    expect(afterDelete.filter((s) => s.accountId !== selected.accountId).reduce((n, s) => n + s.count, 0)).toBe(
      beforeOthers,
    );
    // No account key, note identifier, title, body, or local path enters test output.
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

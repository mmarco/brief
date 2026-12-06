/**
 * Real Apple Calendar and Google Calendar in Settings and Content. Only the owned temporary Brief profile is changed.
 * Before add-inbox-priorities (D12) these flows ran through the Today page and its two reads; Today is gone, so the
 * account states come from Settings' status read and the events from Content.
 */
import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

const bundle = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
const hash = (): string => {
  const output = spawnSync('codesign', ['-dvvv', bundle], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(`${output.stdout}${output.stderr}`)?.[1] ?? '';
};

/** The account states of an enabled calendar account (Settings' account rows). */
const ENABLED_STATES = new Set(['connected', 'importing', 'interrupted']);

/** One calendar source's accounts, as Settings reads them. */
const calendarAccounts = (page: Page, source: 'apple-calendar' | 'google-calendar') =>
  page.evaluate(
    async (id) =>
      (await window.brief.listConnectorStatus())
        .filter((row) => row.id === id)
        .flatMap((row) => row.accounts ?? [])
        .map((account) => ({ accountId: account.id, key: account.key, state: account.state, count: account.count })),
    source,
  );

/** The events one calendar source holds, as Content counts them. */
const heldEvents = (page: Page, source: 'apple-calendar' | 'google-calendar') =>
  page.evaluate(
    async (id) =>
      (await window.brief.inspectionSummaries())
        .filter((row) => row.source === id)
        .reduce((n, row) => n + row.count, 0),
    source,
  );

test('real Apple Calendar appears in Content and opens a source detail', async () => {
  test.skip(process.platform !== 'darwin', 'macOS Calendar only');
  test.setTimeout(180_000);
  const before = hash();
  expect(before).not.toBe('');
  const dir = mkdtempSync(join(tmpdir(), 'brief-consumer-calendar-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const result = await page.evaluate(() => window.brief.connectConnector('apple-calendar'));
    const accounts = await calendarAccounts(page, 'apple-calendar');
    const eventCount = await heldEvents(page, 'apple-calendar');
    console.log('[real Content Apple Calendar]', {
      status: result.status,
      error: result.error ?? null,
      accountCount: accounts.length,
      eventCount,
    });
    test.skip(
      result.status !== 'connected',
      `Apple Calendar unavailable: ${result.status} (${result.error ?? 'no detail'})`,
    );
    test.skip(eventCount === 0, 'Apple Calendar imported, but holds no event');
    await page.evaluate(() => {
      location.hash = '/content?source=apple-calendar';
    });
    const row = page.locator('.content-browser__row').first();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByTestId('apple-calendar-when')).toBeVisible();
    const enabled = accounts.filter((a) => ENABLED_STATES.has(a.state));
    if (enabled.length > 1) {
      const selected = enabled[0]!;
      const disconnected = await page.evaluate(
        (accountId) => window.brief.disconnectConnector('apple-calendar', { retention: 'keep', accountId }),
        selected.accountId,
      );
      expect(disconnected.status).toBe('connected');
      const after = await calendarAccounts(page, 'apple-calendar');
      expect(ENABLED_STATES.has(after.find((a) => a.accountId === selected.accountId)?.state ?? '')).toBe(false);
      expect(after.filter((a) => ENABLED_STATES.has(a.state)).length).toBe(enabled.length - 1);
      const removed = await page.evaluate(
        (accountId) => window.brief.deleteSourceData('apple-calendar', { accountId }),
        selected.accountId,
      );
      expect(removed.status).toBe('connected');
      const afterDelete = await calendarAccounts(page, 'apple-calendar');
      expect(removed.accounts?.find((a) => a.id === selected.accountId)?.count).toBe(0);
      expect(afterDelete.filter((a) => ENABLED_STATES.has(a.state)).length).toBe(enabled.length - 1);
      const key = removed.accounts?.find((a) => a.id === selected.accountId)?.key;
      expect(key).toBeTruthy();
      const reimported = await page.evaluate(
        (accountKey) => window.brief.connectConnector('apple-calendar', { accountKey }),
        key!,
      );
      expect(reimported.status, reimported.error).toBe('connected');
      const afterReconnect = await calendarAccounts(page, 'apple-calendar');
      // The same account comes back enabled: same id (the status row's `id`), same key; no new account is made.
      const back = afterReconnect.find((a) => a.accountId === selected.accountId);
      expect(ENABLED_STATES.has(back?.state ?? '')).toBe(true);
      expect(back?.key).toBe(key);
      expect(afterReconnect.filter((a) => a.key === key)).toHaveLength(1);
    } else
      console.log('[real Apple Calendar account isolation]', {
        status: 'unavailable',
        enabledAccounts: enabled.length,
      });
    expect(hash()).toBe(before);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('retained real Google Calendar imports report their coverage in an isolated profile', async () => {
  test.skip(process.env.BRIEF_REAL_GOOGLE_CALENDAR_SNAPSHOT_QA !== '1', 'opt-in real-data snapshot');
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-consumer-google-calendar-'));
  const original = new Database(join(homedir(), 'Library', 'Application Support', 'Brief', 'brief.db'), {
    readonly: true,
    fileMustExist: true,
  });
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    await original.backup(join(dir, 'brief.db'));
    app = await launchServices(dir, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const google = await calendarAccounts(page, 'google-calendar');
    expect(google.length).toBeGreaterThan(0);
    const eventCount = await heldEvents(page, 'google-calendar');
    console.log('[real Content Google Calendar snapshot]', {
      accountCount: google.length,
      enabledCount: google.filter((a) => ENABLED_STATES.has(a.state)).length,
      eventCount,
      status: eventCount ? 'available' : 'empty',
    });
    if (eventCount) {
      await page.evaluate(() => {
        location.hash = '/content?source=google-calendar';
      });
      const row = page.locator('.content-browser__row').first();
      await expect(row).toBeVisible();
      await row.click();
      await expect(page.getByTestId('calendar-when')).toBeVisible();
    }
  } finally {
    await app?.close();
    original.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

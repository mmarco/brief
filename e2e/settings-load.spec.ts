/** Owned synthetic profile only. No normal profile or shared dev bundle is opened. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { platform, arch, cpus } from 'node:os';

/** The Priorities quadrant grid: it renders only after the page's first read. */
const PRIORITIES_GRID = '[data-testid="priorities-page"] .brief-priorities__grid';

/** One read for each account change the rail sees while Settings loads; 3 measured on 2026-12-01. */
const MAX_RAIL_SUMMARY_READS = 6;

test('Settings stays usable with pending status and large mail; focused history and Search recover', async ({}, info) => {
  test.setTimeout(90_000);
  const output = execFileSync(
    process.execPath,
    [resolve('node_modules/vite-node/vite-node.mjs'), 'scripts/probe-settings-load.ts', '--keep-test-profile'],
    { encoding: 'utf8' },
  );
  const dir = JSON.parse(output.trim().split('\n').at(-1)!).profile as string;
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_WHATSAPP_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    // The sidebar shows the chat rail on every page (#282), so the rail reads the source
    // summaries again on each account change. Those reads must stay few and must not stall
    // the main process: the count and the heartbeat below hold both.
    // Measure return navigation after Windows has completed its initial lazy reader startup.
    // Cold first-read latency remains separate Windows parity acceptance.
    // The home page is Priorities (add-inbox-priorities D12 removed Today); its grid renders after its first read.
    if (process.platform === 'win32') await expect(page.locator(PRIORITIES_GRID)).toBeVisible();
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    const dock = page.getByRole('complementary', { name: 'Assistant', exact: true });
    await dock.getByRole('button', { name: 'History' }).click();
    await expect(dock.getByRole('textbox', { name: 'Search chats' })).toBeVisible();
    await page.getByRole('button', { name: 'Collapse Assistant', exact: true }).click();
    // Test-only wrappers retain registry validation and the actual worker metadata path.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const state = {
        gaps: [] as number[],
        summaryCalls: 0,
        statusCalls: 0,
        last: performance.now(),
        timer: undefined as ReturnType<typeof setInterval> | undefined,
        original: handlers.get('brief:listConnectorStatus')!,
      };
      state.timer = setInterval(() => {
        const now = performance.now();
        state.gaps.push(now - state.last);
        state.last = now;
      }, 20);
      (globalThis as unknown as { settingsProbe: typeof state }).settingsProbe = state;
      const summary = handlers.get('brief:inspectionSummaries')!;
      ipcMain.removeHandler('brief:inspectionSummaries');
      ipcMain.handle('brief:inspectionSummaries', (...args) => {
        state.summaryCalls++;
        return summary(...args);
      });
      ipcMain.removeHandler('brief:listConnectorStatus');
      ipcMain.handle('brief:listConnectorStatus', async (...args) => {
        state.statusCalls++;
        await new Promise((r) => setTimeout(r, 2100));
        return state.original(...args);
      });
    });
    const start = performance.now();
    await page.getByTestId('shell-sidebar').getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible();
    // A brand page shows while its status is still loading, never blocked by it.
    await page.getByTestId('settings-section-whatsapp').click();
    await expect(page.getByTestId('settings-brand-whatsapp')).toBeVisible();
    await expect(page.getByTestId('connector-status-availability')).toContainText('Loading');
    const preferenceMs = performance.now() - start;
    expect(preferenceMs).toBeLessThan(2000);
    await page.evaluate((grid) => {
      let start = 0;
      const state = { paintMs: -1 };
      Reflect.set(window, 'ownedNavigationTiming', state);
      document.addEventListener(
        'click',
        (event) => {
          if ((event.target as Element).closest('a[href="#/"]')) start = performance.now();
        },
        { capture: true, once: true },
      );
      const observer = new MutationObserver(() => {
        const target = document.querySelector(grid);
        if (start && target && target.getBoundingClientRect().width > 0) {
          observer.disconnect();
          requestAnimationFrame(() => {
            state.paintMs = performance.now() - start;
          });
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, PRIORITIES_GRID);
    const navigation = performance.now();
    await page.getByRole('link', { name: 'Priorities', exact: true }).click();
    await expect(page.locator(PRIORITIES_GRID)).toBeVisible();
    const navigationMs = performance.now() - navigation;
    if (process.platform === 'win32')
      await page.waitForFunction(
        () => (Reflect.get(window, 'ownedNavigationTiming') as { paintMs: number }).paintMs >= 0,
      );
    const paintMs = await page.evaluate(
      () => (Reflect.get(window, 'ownedNavigationTiming') as { paintMs: number }).paintMs,
    );
    await info.attach('navigation-measured-boundaries', {
      body: JSON.stringify({ automationMs: navigationMs, paintMs }),
      contentType: 'application/json',
    });
    // Native Windows CDP polling adds roughly half a second after the DOM is
    // visible. Keep the same 500ms UI budget, measured from the actual click
    // through its first rendered frame; preserve the existing Mac gate.
    if (process.platform === 'win32') expect(paintMs).toBeGreaterThanOrEqual(0);
    expect(process.platform === 'win32' ? paintMs : navigationMs).toBeLessThan(500);
    await page.getByTestId('shell-sidebar').getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByTestId('settings-section-whatsapp').click();
    await expect(page.getByTestId('account-whatsapp-whatsapp')).toBeVisible({ timeout: 10_000 });
    const history = await page.evaluate(() => window.brief.getWhatsappHistory());
    expect(Object.values(history)[0]?.chats).toBeGreaterThan(0);
    const search = await page.evaluate(() => window.brief.search('Synthetic'));
    expect(search).toBeDefined();
    const evidence = await app.evaluate(() => {
      const s = (
        globalThis as unknown as {
          settingsProbe: {
            timer: ReturnType<typeof setInterval>;
            gaps: number[];
            summaryCalls: number;
            statusCalls: number;
          };
        }
      ).settingsProbe;
      clearInterval(s.timer);
      return { maxHeartbeatGapMs: Math.max(...s.gaps), summaryCalls: s.summaryCalls, statusCalls: s.statusCalls };
    });
    expect(evidence.summaryCalls).toBeLessThanOrEqual(MAX_RAIL_SUMMARY_READS);
    expect(evidence.maxHeartbeatGapMs).toBeLessThanOrEqual(250);
    console.log(
      JSON.stringify({
        settingsLoad: {
          records: 4001,
          mailRecords: 4000,
          bodyChars: 'Synthetic mail body. '.length * 1024,
          platform: platform(),
          arch: arch(),
          cpu: cpus()[0]?.model,
          preferenceMs,
          navigationMs,
          navigationPaintMs: paintMs,
          navigationTimingBasis:
            process.platform === 'win32' ? 'renderer-click-to-first-frame' : 'automation-wall-clock',
          ...evidence,
        },
      }),
    );
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

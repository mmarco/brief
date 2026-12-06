/**
 * complete-uat-ws10-navigation-recovery task 3.6, row F01-g (design D8): the navigation timings of
 * e2e/perf-navigation.spec.ts at representative scale, over a VACUUM INTO copy of the user's normal profile.
 * Opt-in (BRIEF_PERF_REAL_QA=1) and each run needs the user's go-ahead. Run `npm run build:test` first:
 *
 *   BRIEF_PERF_REAL_QA=1 npx playwright test e2e/qa-real-perf-navigation.spec.ts --workers=1
 *
 * The normal profile is only read (e2e/helpers/realProfileCopy.ts, the copy qa-real-tool-ask takes). Only brief.db
 * is copied into an owned temp profile, so no token, credential or helper store comes along and no source account
 * can reach its provider; the cloud keys and OAuth client ids are blanked and the local model address points nowhere,
 * so nothing reaches a model either. Stock Electron from a built `out/`, never the shared Brief-Dev bundle. The copy
 * is deleted at the end.
 *
 * Aggregates only: timings (median and nearest-rank p95 of 5 launches), the slow-read and slow-IPC line counts by
 * read name, the copy's duration and its record count. No row text, title, name, identifier or path is printed or
 * attached, and no screenshot, trace or video is kept. The test asserts invariants only (held rows visible, no false
 * zero, selection preserved), never a time bound.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ROWS,
  countSlowLines,
  startZeroWatch,
  stopZeroWatch,
  summarizeRows,
  timeNextPage,
  timeTo,
} from './helpers/navigationTiming';
import { vacuumCopyOfRealProfile } from './helpers/realProfileCopy';

const RUNS = 5;

test.use({ screenshot: 'off', trace: 'off', video: 'off' });

test('navigation timings over a copy of the real profile (F01-g), aggregates only', async ({}, testInfo) => {
  test.skip(process.env.BRIEF_PERF_REAL_QA !== '1', 'opt-in real-copy measurement; needs the go-ahead per run');
  test.setTimeout(30 * 60_000);
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'brief-real-perf-')));
  const profile = join(root, 'profile');
  mkdirSync(profile);
  const samples: Record<string, number[]> = {};
  const record = (row: string, ms: number) => (samples[row] ??= []).push(ms);
  const slowRead: Record<string, number> = {};
  const slowIpc: Record<string, number> = {};
  const skipped: Record<string, string> = {};
  let app: ElectronApplication | undefined;
  try {
    const { copyMs } = vacuumCopyOfRealProfile(profile);
    const copy = new Database(join(profile, 'brief.db'), { readonly: true });
    const records = (copy.prepare('SELECT count(*) n FROM source_records').get() as { n: number }).n;
    const chat = (
      copy.prepare('SELECT id FROM chats ORDER BY last_active_at DESC LIMIT 1').get() as { id: string } | undefined
    )?.id;
    copy.close();

    for (let run = 1; run <= RUNS; run++) {
      await test.step(`launch ${run}`, async () => {
        const started = performance.now();
        app = await electron.launch({
          args: ['.', `--user-data-dir=${profile}`],
          timeout: 300_000,
          env: {
            ...process.env,
            ANTHROPIC_API_KEY: '',
            LLMAPI_API_KEY: '',
            BRIEF_GMAIL_OAUTH_CLIENT_ID: '',
            BRIEF_GMAIL_OAUTH_CLIENT_SECRET: '',
            BRIEF_MICROSOFT_CLIENT_ID: '',
            BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
          },
        });
        let rest = '';
        const collect = (chunk: Buffer) => {
          const lines = (rest + chunk.toString('utf8')).split('\n');
          rest = lines.pop() ?? '';
          for (const line of lines) countSlowLines(line, slowRead, slowIpc);
        };
        app.process().stdout?.on('data', collect);
        app.process().stderr?.on('data', collect);
        const page: Page = await app.firstWindow();
        await page.waitForSelector(ROWS.priorities, { state: 'attached', timeout: 300_000 });
        await page.waitForFunction(() => !!window.brief);
        record('F01-g launch to Priorities', performance.now() - started);
        await app.evaluate(({ BrowserWindow }) => {
          for (const w of BrowserWindow.getAllWindows()) w.webContents.setBackgroundThrottling(false);
        });
        await page.setViewportSize({ width: 1280, height: 860 });

        record('F01-g Priorities to first Inbox row', await timeTo(page, '/inbox', ROWS.inbox));
        record('F01-g content', await timeTo(page, '/content', ROWS.content));
        record('F01-g people', await timeTo(page, '/contacts', ROWS.people));
        record('F01-g inbox', await timeTo(page, '/inbox', ROWS.inbox));
        if (chat) record('F01-g saved Ask', await timeTo(page, `/ask/${encodeURIComponent(chat)}`, ROWS.ask));
        else skipped['F01-g saved Ask'] = 'the copy holds no saved Ask chat';

        await timeTo(page, '/content', ROWS.content);
        if (await page.getByTestId('page-next').isEnabled())
          record('F01-g content next page', await timeNextPage(page, ROWS.content));
        else skipped['F01-g content next page'] = 'one Content page';
        await timeTo(page, '/inbox', ROWS.inbox);
        if (await page.getByTestId('page-next').isEnabled())
          record('F01-g inbox next page', await timeNextPage(page, ROWS.inbox));
        else skipped['F01-g inbox next page'] = 'one Inbox page';

        // Selection preserved across Back (the copy's read state may change; the normal profile never does).
        await timeTo(page, '/content', ROWS.content);
        await timeTo(page, '/inbox', ROWS.inbox);
        await page.locator(ROWS.inbox).first().click();
        await expect.poll(() => page.evaluate(() => /[?&](group|record)=/.test(location.hash))).toBe(true);
        const chosen = await page.evaluate(() => location.hash);
        await timeTo(page, '/content', ROWS.content);
        await page.goBack();
        await expect.poll(() => page.evaluate((h) => location.hash === h, chosen)).toBe(true);

        // Held rows and counts through the background refreshes of a few idle seconds.
        await startZeroWatch(page);
        await page.waitForTimeout(5_000);
        const watched = await stopZeroWatch(page);
        expect(watched.minRows, 'held rows stay').toBeGreaterThan(0);
        expect(watched.zeroHead, 'no false zero').toBe(false);
        await app.close();
        app = undefined;
      });
    }

    const report = {
      method:
        'renderer-side, address change to first destination row (MutationObserver); launch from before electron.launch to Priorities attached; built out/, stock Electron, VACUUM INTO copy of the normal profile',
      copyMs,
      records,
      rows: summarizeRows(samples),
      skipped,
      slowReadLines: slowRead,
      slowIpcLines: slowIpc,
    };
    const body = JSON.stringify(report, null, 2);
    await testInfo.attach('navigation-performance-real', { body, contentType: 'application/json' });
    if (process.env.BRIEF_PERF_OUT) writeFileSync(process.env.BRIEF_PERF_OUT, body);
    console.log(`[perf-real] ${JSON.stringify(report)}`);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

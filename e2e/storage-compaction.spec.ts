/**
 * Profile storage maintenance at launch (reclaim-profile-storage,
 * profile-storage-maintenance spec).
 *
 * A profile an older build created (auto_vacuum none) with free space is
 * compacted once, behind the updating window, and then opens normally with
 * its data intact; quitting during the rewrite leaves it exactly as it was;
 * a new profile needs none of it. Each test has its own temp profile. The
 * threshold is lowered through BRIEF_STORAGE_COMPACT_MIN_BYTES, which only a
 * dev build reads (stock Electron under Playwright is one).
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MB, createLegacyFile, fill, inspect } from './helpers/profileBuilders';

const ENV = { LLMAPI_API_KEY: '', BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1', BRIEF_NOTESTORE_PATH: '/nonexistent' };

const launchEvidence: Array<{ urls: string[]; log: string[]; process: ReturnType<ElectronApplication['process']> }> =
  [];
test.beforeEach(() => {
  launchEvidence.length = 0;
});
test.afterEach(async ({}, info) => {
  await info.attach('storage-launches', {
    body: JSON.stringify(launchEvidence.map((x) => ({ urls: x.urls, log: x.log, exitCode: x.process.exitCode }))),
    contentType: 'application/json',
  });
});

interface Launched {
  app: ElectronApplication;
  urls: string[];
  log: string[];
  probes: Promise<void>[];
}

/** Launch on `dir`, recording every window's address and main's log lines. */
async function launch(dir: string, env: Record<string, string> = {}): Promise<Launched> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${dir}`],
    env: { ...process.env, ...ENV, ...env },
    timeout: 30_000,
  });
  const urls: string[] = [],
    log: string[] = [];
  let rest = ''; // a line split across two chunks is one line
  const collect = (chunk: Buffer) => {
    const lines = (rest + chunk.toString('utf8')).split('\n');
    rest = lines.pop() ?? '';
    log.push(...lines.filter(Boolean));
  };
  app.process().stdout?.on('data', collect);
  app.process().stderr?.on('data', (chunk: Buffer) => log.push(...chunk.toString('utf8').split('\n').filter(Boolean)));
  launchEvidence.push({ process: app.process(), urls, log });
  // The updating window has no preload: nothing in it may reach IPC. Each
  // probe is awaited before a test asserts on it, so a window that closed
  // first reads as a failed probe, never as a silent pass.
  const probes: Promise<void>[] = [];
  const saw = (page: Page): void => {
    urls.push(page.url());
    if (page.url().endsWith('#/updating'))
      probes.push(
        page
          .evaluate(() => 'brief' in window)
          .then(
            (hasApi) => {
              log.push(`[test] updating window exposes window.brief: ${hasApi}`);
            },
            () => {
              log.push('[test] updating window probe failed');
            },
          ),
      );
  };
  app.on('window', (page) => {
    saw(page);
    page.on('framenavigated', () => saw(page));
  });
  for (const page of app.windows()) urls.push(page.url());
  return { app, urls, log, probes };
}

/** The main window: the one whose preload exposed `window.brief`. */
async function mainWindow(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const page of app.windows()) {
          if (page.isClosed()) continue;
          const hasApi = await page
            .evaluate(() => Boolean((window as unknown as { brief?: unknown }).brief))
            .catch(() => false);
          if (hasApi) {
            found = page;
            return true;
          }
        }
        return false;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  return found!;
}

/** Run Brief once on a legacy file so its schema exists, then close it. */
async function migrate(dir: string): Promise<void> {
  createLegacyFile(dir);
  const { app } = await launch(dir);
  await mainWindow(app);
  await app.close();
}

test('a legacy profile with free space is compacted once at launch and opens with its data', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-e2e-storage-'));
  let app: ElectronApplication | undefined;
  try {
    await migrate(dir);
    fill(dir, 20, 60);
    const before = inspect(dir);
    expect(before).toMatchObject({ mode: 0, live: 20, chat: 1 });
    expect(before.freeBytes).toBeGreaterThan(50 * MB);

    const first = await launch(dir, { BRIEF_STORAGE_COMPACT_MIN_BYTES: String(8 * MB) });
    app = first.app;
    const page = await mainWindow(app);

    expect(first.urls.some((url) => url.endsWith('#/updating'))).toBe(true);
    await Promise.all(first.probes);
    expect(first.log).toContain('[test] updating window exposes window.brief: false');
    expect(first.log).not.toContain('[test] updating window exposes window.brief: true');
    expect(first.log.filter((line) => line.startsWith('[storage] compaction done'))).toHaveLength(1);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await page.locator('#assistant-dock').getByRole('button', { name: 'History' }).click();
    await expect(page.getByText('A chat from before the update')).toBeVisible();
    await app.close();
    app = undefined;
    const after = inspect(dir);
    expect(after).toMatchObject({ mode: 2, live: 20, chat: 1, integrity: 'ok' });
    expect(after.fileBytes).toBeLessThan(before.fileBytes - 50 * MB);

    // Already compacted: no window and no rewrite at the next launch.
    const second = await launch(dir, { BRIEF_STORAGE_COMPACT_MIN_BYTES: '1' });
    app = second.app;
    await mainWindow(app);
    expect(second.urls.some((url) => url.endsWith('#/updating'))).toBe(false);
    expect(second.log.some((line) => line.startsWith('[storage] compaction'))).toBe(false);
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quitting during the compaction leaves the profile as it was, and the next launch finishes it', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-e2e-storage-quit-'));
  let app: ElectronApplication | undefined;
  try {
    await migrate(dir);
    // Enough live data that the rewrite is still running when quit arrives.
    fill(dir, 500, 60);
    const before = inspect(dir);

    const first = await launch(dir, { BRIEF_STORAGE_COMPACT_MIN_BYTES: String(8 * MB) });
    app = first.app;
    await expect.poll(() => first.urls.some((url) => url.endsWith('#/updating')), { timeout: 30_000 }).toBe(true);
    const exited = new Promise((resolve) => app!.process().once('exit', resolve));
    await app
      .evaluate(({ app: electronApp }) => {
        electronApp.quit();
      })
      .catch(() => undefined);
    await exited;
    app = undefined;

    expect(first.log.some((line) => line.startsWith('[storage] compaction done'))).toBe(false);
    const interrupted = inspect(dir);
    expect(interrupted).toMatchObject({ mode: 0, live: 500, chat: 1, integrity: 'ok' });
    expect(interrupted.freeBytes).toBe(before.freeBytes);

    const second = await launch(dir, { BRIEF_STORAGE_COMPACT_MIN_BYTES: String(8 * MB) });
    app = second.app;
    await mainWindow(app);
    expect(second.log.filter((line) => line.startsWith('[storage] compaction done'))).toHaveLength(1);
    await app.close();
    app = undefined;
    expect(inspect(dir)).toMatchObject({ mode: 2, live: 500, chat: 1, integrity: 'ok' });
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a new profile starts incremental and needs no compaction', async () => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-e2e-storage-new-'));
  let app: ElectronApplication | undefined;
  try {
    const launched = await launch(dir, { BRIEF_STORAGE_COMPACT_MIN_BYTES: '1' });
    app = launched.app;
    await mainWindow(app);
    expect(launched.urls.some((url) => url.endsWith('#/updating'))).toBe(false);
    expect(launched.log.some((line) => line.startsWith('[storage] compaction'))).toBe(false);
    await app.close();
    app = undefined;
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      expect(db.pragma('auto_vacuum', { simple: true })).toBe(2);
    } finally {
      db.close();
    }
  } finally {
    await app?.close().catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
});

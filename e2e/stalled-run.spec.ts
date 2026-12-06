/**
 * A run without progress is ended (source-sync, refactoring-roadmap-2026-10
 * D9), against the spawned imsg fixture stub with a 20 s progress deadline:
 *
 *   Connect imports and commits pages
 *   → the stub's history replies are delayed past the deadline (its `slow`
 *     scenario, picked up by the next worker main forks)
 *   → the scheduled check is ended with run-stalled: the account shows that
 *     failure in Settings, its committed records stay, and the stalled
 *     worker is gone
 *   → with the delay removed, the backoff's next check succeeds on a fresh
 *     worker.
 *
 * The stub reads its scenario from the environment the backfill worker
 * inherits from main when it is forked, so the test changes main's
 * process.env and lets the next fork pick it up.
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';

test('a stalled iMessage check is ended with run-stalled, keeps its pages, and the next check runs a fresh worker', async () => {
  test.skip(process.platform !== 'darwin', 'Native Messages acquisition and its stalled helper require macOS.');
  test.setTimeout(300_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-stalled-run-'));
  const attachments = join(dir, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  let app: ElectronApplication | undefined;
  let logs: string[] = [];
  // One corpus anchor for every stub spawn, so an unchanged corpus reads as unchanged.
  const anchor = Date.now();
  const records = (): number => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return (
        db.prepare(`SELECT count(*) n FROM source_records WHERE kind='imessage' AND state='live'`).get() as {
          n: number;
        }
      ).n;
    } finally {
      db.close();
    }
  };
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: String(anchor),
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        BRIEF_BACKFILL_PROGRESS_DEADLINE_MS: '20000',
      },
    });
    const electronApp = app;
    // Main's own log lines (worker dispatches, stalls, failures), attached to the report.
    const lines: string[] = [];
    const collect = (chunk: Buffer): void => {
      lines.push(
        ...chunk
          .toString('utf8')
          .split('\n')
          .filter((line) => /\[(backfill|sync|imessage)/.test(line)),
      );
    };
    app.process().stdout?.on('data', collect);
    app.process().stderr?.on('data', collect);
    logs = lines;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const backfillWorkers = (): Promise<number[]> =>
      electronApp.evaluate(({ app: main }) =>
        main
          .getAppMetrics()
          .filter((m) => m.type === 'Utility' && m.name === 'brief-backfill')
          .map((m) => m.pid),
      );
    const imessage = async () =>
      (await page.evaluate(() => window.brief.listSourceSyncStatus())).find((row) => row.source === 'imessage');

    // Connect imports and commits pages; let its file copies and projections settle.
    const state = await page.evaluate(() => window.brief.connectConnector('imessage'));
    expect(state.status, state.error ?? '').toBe('connected');
    await expect.poll(records, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect
      .poll(
        async () => {
          const row = await imessage();
          return row !== undefined && row.filePending === 0 && row.status === 'idle';
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    const committed = records();
    const before = (await imessage())!;
    expect(before.lastSuccessAt).not.toBeNull();

    // Every history reply now takes 45 s, past the 20 s deadline but inside the
    // client's own 60 s request deadline, and the corpus moves an hour later so
    // every chat is active since its stored tip and the catch-up asks for its
    // history. Only a newly forked worker sees it.
    await electronApp.evaluate(
      (_electron, later) => {
        process.env.IMSG_STUB_SCENARIO = 'slow';
        process.env.IMSG_STUB_DELAY_MS = '45000';
        process.env.IMSG_STUB_NOW = later;
      },
      String(anchor + 3_600_000),
    );
    for (const pid of await backfillWorkers()) process.kill(pid, 'SIGKILL');
    await expect.poll(backfillWorkers).toEqual([]);

    // The scheduled check (about a minute after Connect) stalls and is ended.
    const stalledWorkers = new Set<number>();
    await expect
      .poll(
        async () => {
          for (const pid of await backfillWorkers()) stalledWorkers.add(pid);
          return (await imessage())?.errorCode ?? null;
        },
        { timeout: 150_000, intervals: [500] },
      )
      .toBe('run-stalled');
    // Restore the stub for the next fork before the backoff's retry (about 30 s later).
    await electronApp.evaluate((_electron, first) => {
      delete process.env.IMSG_STUB_SCENARIO;
      delete process.env.IMSG_STUB_DELAY_MS;
      process.env.IMSG_STUB_NOW = first;
    }, String(anchor));
    const failed = (await imessage())!;
    expect(failed).toMatchObject({ status: 'waiting-to-retry', errorCode: 'run-stalled' });
    expect(failed.lastSuccessAt).toBe(before.lastSuccessAt);
    expect(failed.nextEligibleAt).not.toBeNull();
    expect(stalledWorkers.size).toBeGreaterThan(0);
    // The committed pages stand.
    expect(records()).toBe(committed);
    // The stalled worker was retired and, with nothing else in flight, killed.
    await expect
      .poll(async () => (await backfillWorkers()).filter((pid) => stalledWorkers.has(pid)), { timeout: 10_000 })
      .toEqual([]);

    // Settings names the reason in plain words, never the code.
    await page.evaluate(() => {
      location.hash = '/settings/apple';
    });
    await expect(page.getByText(/the check stopped making progress and was ended/).first()).toBeVisible({
      timeout: 15_000,
    });

    // The backoff's next check runs on a fresh worker and succeeds.
    const freshWorkers = new Set<number>();
    await expect
      .poll(
        async () => {
          for (const pid of await backfillWorkers()) if (!stalledWorkers.has(pid)) freshWorkers.add(pid);
          const row = await imessage();
          return row !== undefined && row.errorCode === null && (row.lastSuccessAt ?? 0) > (before.lastSuccessAt ?? 0);
        },
        { timeout: 90_000, intervals: [500] },
      )
      .toBe(true);
    expect(freshWorkers.size).toBeGreaterThan(0);
    expect(records()).toBe(committed);
  } finally {
    await test.info().attach('main-log', { body: logs.join('\n'), contentType: 'text/plain' });
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

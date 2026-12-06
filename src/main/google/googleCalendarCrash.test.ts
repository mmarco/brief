/**
 * Task 5.7: the Google Calendar driver killed for real (an OS process, and an
 * Electron utilityProcess owned by UtilityClient) before and after a page
 * commits, and a disable racing the import from a second SQLite connection.
 */
import { it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../../db/index';
import { activateGoogleCalendar } from '../../db/google/googleCalendarAccounts';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { GoogleCalendarClient } from '../../connectors/google-calendar/api-client';
import { runGoogleCalendarSource } from '../googleCalendarSourceDriver';
import { crashCalendarApi, CRASH_ACCOUNT, CRASH_EVENTS, CRASH_T0 } from '../testing/googleCalendarCrashFixture';

let bundleDir: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, 'google-calendar-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/googleCalendarCrashChild.ts'),
      parent: resolve('src/main/testing/gmailCrashElectron.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
});
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

const client = () =>
  new GoogleCalendarClient({
    credentials: { clientId: 'c', clientSecret: 's' },
    fetchImpl: crashCalendarApi().fetchImpl,
    now: () => CRASH_T0,
    tokens: { accessToken: 'a', refreshToken: 'r', expiresAtMs: 9e15, refreshTokenExpiresAtMs: null, scope: '' },
  });
const count = (db: ReturnType<typeof open>) =>
  (db.prepare('SELECT count(*) n FROM google_calendar_events').get() as { n: number }).n;

function start(runtime: 'node' | 'utility', dir: string, args: string[]) {
  return runtime === 'node'
    ? spawn(process.execPath, ['--import', 'tsx', resolve('src/main/testing/googleCalendarCrashChild.ts'), ...args], {
        stdio: ['ignore', 'ignore', 'pipe'],
      })
    : spawn(
        electronPath as unknown as string,
        [
          join(bundleDir, 'parent.mjs'),
          ...args,
          join(bundleDir, 'child.mjs'),
          `--user-data-dir=${join(dir, 'electron')}`,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
}
async function waitFor(path: string, child: { exitCode: number | null }): Promise<boolean> {
  const deadline = Date.now() + 10_000;
  while (!existsSync(path) && Date.now() < deadline && child.exitCode === null)
    await new Promise((r) => setTimeout(r, 20));
  return existsSync(path);
}

for (const runtime of ['node', 'utility'] as const)
  for (const barrier of ['before-commit', 'after-commit'] as const)
    it(`resumes after SIGKILL at ${barrier} (${runtime}) with no gaps or duplicates`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'gcal-crash-')),
        db = open(join(dir, 'db'));
      const account = activateGoogleCalendar(db, CRASH_ACCOUNT);
      const child = start(runtime, dir, [dir, JSON.stringify(account), barrier]);
      let errors = '';
      child.stderr!.on('data', (d) => {
        errors += String(d);
      });
      const closed = new Promise<void>((r) => child.on('close', () => r()));
      try {
        expect(await waitFor(join(dir, 'barrier'), child), errors).toBe(true);
        if (runtime === 'node') child.kill('SIGKILL');
        await closed;
        if (runtime === 'utility') expect(existsSync(join(dir, 'worker-exited')), errors).toBe(true);
        expect(count(db)).toBe(barrier === 'before-commit' ? 0 : 2);
        await runGoogleCalendarSource(db, client(), account, {
          workDomains: [],
          signal: new AbortController().signal,
          now: () => CRASH_T0,
        });
        expect(count(db)).toBe(CRASH_EVENTS);
        expect(db.prepare('SELECT max(revision) r FROM source_records WHERE account_id=?').get(account.id)).toEqual({
          r: 1,
        });
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }, 20_000);

it('fences every write after a disable from a second connection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gcal-race-')),
    db = open(join(dir, 'db'));
  const account = activateGoogleCalendar(db, CRASH_ACCOUNT);
  const child = start('node', dir, [dir, JSON.stringify(account), 'disable-race']);
  let errors = '';
  child.stderr!.on('data', (d) => {
    errors += String(d);
  });
  const closed = new Promise<void>((r) => child.on('close', () => r()));
  try {
    expect(await waitFor(join(dir, 'barrier'), child), errors).toBe(true);
    expect(count(db)).toBe(2);
    setSourceEnabled(db, account.id, false); // generation++ from this, the parent's connection
    const rows = db.prepare('SELECT * FROM google_calendar_events ORDER BY record_id').all();
    writeFileSync(join(dir, 'go'), 'yes');
    expect(await waitFor(join(dir, 'result'), child), errors).toBe(true);
    await closed;
    expect(readFileSync(join(dir, 'result'), 'utf8')).not.toBe('completed');
    expect(db.prepare('SELECT * FROM google_calendar_events ORDER BY record_id').all()).toEqual(rows);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    await closed;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

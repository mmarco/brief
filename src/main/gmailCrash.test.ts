import { it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawnOwned as spawn } from '../shared/node/ownedProcess';
import { mkdtempSync, rmSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient } from '../connectors/gmail/gog-client';
import { createGmailFixture, fixtureTokens, FIXTURE_SELF_EMAIL } from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';
let bundleDir: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundleDir = mkdtempSync(join(cache, 'gmail-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/gmailCrashChild.ts'),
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
for (const runtime of ['node', 'utility'])
  for (const barrier of ['before-commit', 'after-commit', 'after-write', 'after-rename', 'during-recovery'])
    it(`recovers after SIGKILL at ${barrier} (${runtime})`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'gmail-crash-')),
        db = open(join(dir, 'db'));
      const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
      const args = [dir, JSON.stringify(account), barrier];
      const child =
        runtime === 'node'
          ? spawn(process.execPath, ['--import', 'tsx', resolve('src/main/testing/gmailCrashChild.ts'), ...args], {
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
      let errors = '';
      child.stderr!.on('data', (data) => {
        errors += String(data);
      });
      const closed = new Promise<void>((resolve) => child.on('close', () => resolve()));
      try {
        const deadline = Date.now() + 10000;
        while (!existsSync(join(dir, 'barrier')) && Date.now() < deadline && child.exitCode === null)
          await new Promise((r) => setTimeout(r, 20));
        expect(existsSync(join(dir, 'barrier')), errors).toBe(true);
        if (runtime === 'node') child.kill('SIGKILL');
        await closed;
        if (runtime === 'utility') expect(existsSync(join(dir, 'worker-exited')), errors).toBe(true);
        const count = (db.prepare('SELECT count(*) n FROM gmail_messages').get() as { n: number }).n;
        expect(count).toBe(barrier === 'before-commit' ? 0 : barrier === 'after-commit' ? 2 : 6);
        expect(db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='downloaded'").get()).toEqual({
          n: 0,
        });
        const fixture = createGmailFixture({ pageSize: 2 });
        const client = new GogGmailClient({
          binaryPath: '/unused',
          gogHome: dir,
          credentials: { clientId: 'c', clientSecret: 's' },
          tokens: fixtureTokens(),
          spawnFn: fixture.spawnFn,
        });
        await runGmailSource(db, client, account, {
          workDomains: [],
          signal: new AbortController().signal,
          filesRoot: join(dir, 'files'),
        });
        expect(db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 6 });
        expect(db.prepare("SELECT count(*) n FROM gmail_attachment_downloads WHERE state='downloaded'").get()).toEqual({
          n: 1,
        });
        expect(db.prepare('SELECT count(*) n FROM gmail_file_cleanup').get()).toEqual({ n: 0 });
        expect(readdirSync(join(dir, 'files', account.id))).toHaveLength(1);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
        db.close();
        rmSync(dir, {
          recursive: true,
          force: true,
          maxRetries: process.platform === 'win32' ? 10 : 0,
          retryDelay: 50,
        });
      }
    }, 15000);
it(
  'measures import throughput and peak RSS in the actual utility worker',
  async () => {
    const { writeFileSync, readFileSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'gmail-utility-bench-')),
      db = open(join(dir, 'db'));
    const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
    writeFileSync(join(dir, 'knobs.sh'), 'GOG_STUB_MESSAGE_COUNT=125\n');
    const child = spawn(
      electronPath as unknown as string,
      [
        join(bundleDir, 'parent.mjs'),
        dir,
        JSON.stringify(account),
        'benchmark',
        join(bundleDir, 'child.mjs'),
        `--user-data-dir=${join(dir, 'electron')}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let errors = '';
    child.stderr!.on('data', (data) => {
      errors += String(data);
    });
    const closed = new Promise<void>((resolve) => child.on('close', () => resolve()));
    try {
      const deadline = Date.now() + (process.platform === 'win32' ? 60000 : 10000);
      while (child.exitCode === null && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      expect(child.exitCode, errors).toBe(0);
      expect(db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 125 });
      const metrics = JSON.parse(readFileSync(join(dir, 'metrics.json'), 'utf8')) as {
        elapsedMs: number;
        workerPeakRssKiB: number;
      };
      console.log(
        JSON.stringify({
          gmailUtilityBenchmark: {
            ...metrics,
            messages: 125,
            listPages: 5,
            helperProcesses: readFileSync(join(dir, 'stub-state', 'invocations')).length,
            fixture: process.platform === 'win32' ? 'spawned native Node fixture' : 'spawned shell helper',
          },
        }),
      );
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await closed;
      db.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 10 : 0, retryDelay: 50 });
    }
  },
  process.platform === 'win32' ? 75000 : 15000,
);

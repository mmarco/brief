import { beforeAll, afterAll, it, expect } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawnOwned as spawn } from '../shared/node/ownedProcess';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { appleMailDriverFixture } from './testing/appleMailDriverFixture';
import { runAppleMailSource } from './appleMailSourceDriver';
let bundles: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundles = mkdtempSync(join(cache, 'apple-mail-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/appleMailCrashChild.ts'),
      parent: resolve('src/main/testing/gmailCrashElectron.ts'),
    },
    outdir: bundles,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
});
afterAll(() => rmSync(bundles, { recursive: true, force: true }));
for (const barrier of ['before-commit', 'after-commit', 'after-write', 'after-rename', 'after-file-commit'])
  it(
    `recovers Apple Mail after actual utilityProcess SIGKILL at ${barrier}`,
    async () => {
      const { root, db, options } = await appleMailDriverFixture();
      const child = spawn(
        electronPath as unknown as string,
        [
          join(bundles, 'parent.mjs'),
          root,
          JSON.stringify(options),
          barrier,
          join(bundles, 'child.mjs'),
          `--user-data-dir=${join(root, 'electron')}`,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr!.on('data', (b) => (errors += String(b)));
      const closed = new Promise<void>((r) => child.on('close', () => r()));
      try {
        // Native Windows startup and owned-job settlement compete with other full-suite forks.
        const end = Date.now() + (process.platform === 'win32' ? 20000 : 10000);
        while (!existsSync(join(root, 'worker-exited')) && Date.now() < end && child.exitCode === null)
          await new Promise((r) => setTimeout(r, 20));
        expect(existsSync(join(root, 'worker-exited')), errors).toBe(true);
        await closed;
        expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({
          n: barrier === 'before-commit' ? 0 : 1,
        });
        await runAppleMailSource(db, { ...options, activate: false });
        expect(db.prepare('SELECT count(*) n FROM apple_mail_messages').get()).toEqual({ n: 1 });
        expect(
          db.prepare("SELECT count(*) n FROM apple_mail_attachment_downloads WHERE state='downloaded'").get(),
        ).toEqual({ n: 2 });
        expect(db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 0 });
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
        db.close();
        rmSync(root, { recursive: true, force: true });
      }
    },
    process.platform === 'win32' ? 30000 : 15000,
  );

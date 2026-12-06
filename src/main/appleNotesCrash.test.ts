import { beforeAll, afterAll, it, expect } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawnOwned as spawn } from '../shared/node/ownedProcess';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { open } from '../db';
import { appleNotesControlGeneration } from '../db/apple/appleNotes';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { runAppleNotesSource } from './appleNotesSourceDriver';

let bundles: string;
beforeAll(async () => {
  const cache = resolve('node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  bundles = mkdtempSync(join(cache, 'apple-notes-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/appleNotesCrashChild.ts'),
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

for (const barrier of ['before-commit', 'after-commit'])
  it(
    `recovers Apple Notes after actual utilityProcess SIGKILL at ${barrier}`,
    async () => {
      const dir = mkdtempSync(join(resolve('node_modules/.cache'), 'apple-notes-crash-data-'));
      const path = join(dir, 'NoteStore.sqlite');
      makeSourceNoteStore(path).close();
      const db = open(join(dir, 'brief.db'));
      const options = { path, activate: true, controlGeneration: appleNotesControlGeneration(db) };
      const child = spawn(
        electronPath as unknown as string,
        [
          join(bundles, 'parent.mjs'),
          dir,
          JSON.stringify(options),
          barrier,
          join(bundles, 'child.mjs'),
          `--user-data-dir=${join(dir, 'electron')}`,
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      );
      let errors = '';
      child.stderr!.on('data', (b) => (errors += String(b)));
      const closed = new Promise<void>((r) => child.on('close', () => r()));
      try {
        const deadline = Date.now() + (process.platform === 'win32' ? 20000 : 10000);
        while (!existsSync(join(dir, 'worker-exited')) && Date.now() < deadline && child.exitCode === null)
          await new Promise((r) => setTimeout(r, 20));
        expect(existsSync(join(dir, 'worker-exited')), errors).toBe(true);
        await closed;
        expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({
          n: barrier === 'before-commit' ? 0 : 1,
        });
        await runAppleNotesSource(db, { ...options, activate: false, signal: new AbortController().signal });
        expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 2 });
        expect(db.prepare('SELECT max(revision) n FROM source_records WHERE kind=?').get('apple-notes')).toEqual({
          n: 1,
        });
        expect(db.pragma('foreign_key_check')).toEqual([]);
      } finally {
        if (child.exitCode === null) child.kill('SIGKILL');
        await closed;
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
    process.platform === 'win32' ? 30000 : 15000,
  );

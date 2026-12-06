import { expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
it.skipIf(process.platform !== 'win32')(
  'UtilityClient exit cannot settle before owned descendants die on worker crash or quit',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-owned-utility-'));
    try {
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      const owner = join(root, 'owner.mjs'),
        worker = join(root, 'worker.js');
      const define = {
        'import.meta.url': JSON.stringify(pathToFileURL(resolve('src/shared/node/ownedProcess.ts')).href),
      };
      buildSync({
        entryPoints: [resolve('src/main/workers/windowsUtilityOwner.ts')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        external: ['electron'],
        outfile: owner,
        define,
      });
      buildSync({
        entryPoints: [resolve('tests/fixtures/owned-utility-worker.ts')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile: worker,
        define,
      });
      for (const mode of ['crash', 'quit']) {
        const profile = join(root, mode);
        mkdirSync(profile);
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        const result = spawnSync(
          require('electron'),
          [
            resolve('tests/fixtures/owned-utility-electron.cjs'),
            profile,
            owner,
            worker,
            join(root, 'tree-' + mode),
            mode,
            process.execPath,
            '--user-data-dir=' + profile,
          ],
          { env, encoding: 'utf8', shell: false, windowsHide: true, timeout: 25000 },
        );
        expect(result.status, result.stderr).toBe(0);
        const line = result.stdout.split(/\r?\n/).find((line) => line.startsWith('OWNED_UTILITY_RESULT='));
        expect(JSON.parse(line!.slice('OWNED_UTILITY_RESULT='.length))).toEqual({ ok: true, mode });
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  60000,
);

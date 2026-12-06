import { expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { startOwnedProcess } from '../src/shared/node/ownedProcess';
vi.mock('electron', () => ({ app: { isPackaged: true, getAppPath: () => process.cwd() } }));
const { wacliBinaryPathFor } = await import('../src/main/sources/whatsapp/binary');
const { slacrawlBinaryPathFor } = await import('../src/main/sources/slack/binary');
const require = createRequire(import.meta.url);
for (const helper of ['wacli', 'slacrawl'] as const) {
  it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
    helper + ' uses actual ARM64 development and simulated packaged resources under system-only PATH',
    async () => {
      const directory = mkdtempSync(join(tmpdir(), 'brief-messaging-Ω & '));
      const project = resolve('.'),
        resources = join(directory, 'packaged Ω & resources');
      try {
        const folder = join(resources, helper);
        mkdirSync(folder, { recursive: true });
        copyFileSync(join(project, 'resources', helper, helper + '.exe'), join(folder, helper + '.exe'));
        for (const packaged of [false, true]) {
          const facts = { env: {}, devBuild: !packaged, projectDir: project, resourcesPath: resources };
          const file =
            helper === 'wacli' ? wacliBinaryPathFor(facts) : slacrawlBinaryPathFor({ ...facts, devSwitches: false });
          expect(require('../scripts/windows/native-artifact.cjs').requireArm64(file).arch).toBe('arm64');
          const signal = new AbortController(),
            systemRoot = process.env.SystemRoot!;
          const owner = startOwnedProcess({
            file,
            args: ['--version'],
            signal: signal.signal,
            env: {
              SystemRoot: systemRoot,
              WINDIR: systemRoot,
              PATH: join(systemRoot, 'System32'),
              HOME: directory,
              USERPROFILE: directory,
              APPDATA: join(directory, 'roaming'),
              LOCALAPPDATA: join(directory, 'local'),
              TEMP: directory,
              TMP: directory,
            },
          });
          const timer = setTimeout(() => signal.abort(), 20000);
          let stdout = '',
            stderr = '';
          owner.child.stdout?.on('data', (chunk: Buffer) => {
            stdout += chunk.toString();
          });
          owner.child.stderr?.on('data', (chunk: Buffer) => {
            stderr += chunk.toString();
          });
          owner.child.stdin?.end();
          try {
            const result = await owner.result;
            expect(result.error).toBeUndefined();
            expect(result.code, stderr).toBe(0);
            expect(stdout.trim().length).toBeGreaterThan(0);
          } finally {
            clearTimeout(timer);
            await owner.terminate();
          }
        }
      } finally {
        const contained = relative(realpathSync.native(tmpdir()), realpathSync.native(directory));
        expect(!contained.startsWith('..') && !isAbsolute(contained)).toBe(true);
        expect(lstatSync(directory).isSymbolicLink()).toBe(false);
        rmSync(directory, { recursive: true, force: true, maxRetries: 4 });
      }
    },
    60000,
  );
}

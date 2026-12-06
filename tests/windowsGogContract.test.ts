import { GOG_ENABLED_COMMANDS } from '../src/connectors/gmail/gog-client';
import { GOG_WRITER_COMMANDS } from '../src/connectors/gmail/gog-writer';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const lock = JSON.parse(readFileSync(new URL('../gog.lock.json', import.meta.url), 'utf8'));
const executable = fileURLToPath(new URL('../resources/gog/gog.exe', import.meta.url));

it('pins a distinct Windows ARM64 archive without changing either Mac artifact', () => {
  expect(lock.artifacts['win32-arm64']).toMatchObject({
    archive: 'zip',
    binaryRelativePath: 'gog.exe',
    sha256: '13a30555b1b9ce9460035e0ceac1bbca4484f3d538d7c65673f3a7fdf96dc66a',
    executableSha256: '514aafae8ec8d2869c23a88b42bb6d2888af97942bbd1f60c2e04a8514ca9302',
    revision: 'a3065f53c38f31ae1c7e0edfcb5923652ee08d03',
  });
  expect(lock.artifacts['darwin-arm64'].sha256).toBe(
    '48d11e8e95c077a4b295b78b0cd33c93349b92a2f0337cace2aff2dd1a8ac07e',
  );
  expect(lock.artifacts['darwin-x64'].sha256).toBe('b953d88a84cf9a5d81f5f31bd76b76b930483a1b81c9574239065f7b5519a320');
});

it.runIf(process.platform === 'win32' && process.arch === 'arm64')(
  'verifies the actual pinned native executable, not a mock or x64 substitute',
  () => {
    const bytes = readFileSync(executable);
    const { requireArm64 } = require('../scripts/windows/native-artifact.cjs');
    expect(requireArm64(executable).arch).toBe('arm64');
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(lock.artifacts['win32-arm64'].executableSha256);
  },
);

it.runIf(process.platform === 'win32' && process.arch === 'arm64')(
  'enforces the read allowlist and no-send boundary before OAuth or any provider dispatch',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'brief-gog-denials-'));
    try {
      const env = { SystemRoot: process.env.SystemRoot, HOME: home, GOG_HOME: home, APPDATA: home, LOCALAPPDATA: home };
      const invoke = (commands: readonly string[]) =>
        spawnSync(
          executable,
          [
            'gmail',
            'drafts',
            'send',
            'brief-contract-missing',
            '--readonly',
            '--gmail-no-send',
            '--no-input',
            '--enable-commands-exact=' + commands.join(','),
          ],
          { env, cwd: home, encoding: 'utf8', shell: false, windowsHide: true, timeout: 10000 },
        );
      const denied = invoke(GOG_ENABLED_COMMANDS);
      expect(denied.error).toBeUndefined();
      expect(denied.status).toBe(2);
      expect(denied.stderr).toMatch(/command "gmail drafts send" is not enabled/);
      const blocked = invoke(GOG_WRITER_COMMANDS);
      expect(blocked.error).toBeUndefined();
      expect(blocked.status).toBe(2);
      expect(blocked.stderr).toMatch(/sending is blocked by --gmail-no-send/);
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);

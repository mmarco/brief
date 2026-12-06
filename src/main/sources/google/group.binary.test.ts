import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { startOwnedProcess } from '../../../shared/node/ownedProcess';
import { installDevFixtures } from '../../devFixturePort';
const state = vi.hoisted(() => ({ packaged: false, root: '' }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.packaged;
    },
    getAppPath: () => state.root,
    getPath: () => state.root,
  },
  safeStorage: {},
  shell: {},
}));
const { resolveGogBinaryPath } = await import('./group');
const require = createRequire(import.meta.url);
const project = fileURLToPath(new URL('../../../../', import.meta.url));
let directory: string, resourcesDescriptor: PropertyDescriptor | undefined;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'brief-google path Ω & '));
  state.root = directory;
  state.packaged = false;
  installDevFixtures(null);
  vi.stubEnv('BRIEF_GOG_BINARY', '');
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', undefined);
  resourcesDescriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'resourcesPath', { value: join(directory, 'packaged resources'), configurable: true });
});
afterEach(() => {
  installDevFixtures(null);
  vi.unstubAllEnvs();
  if (resourcesDescriptor) Object.defineProperty(process, 'resourcesPath', resourcesDescriptor);
  else Reflect.deleteProperty(process, 'resourcesPath');
  const within = relative(tmpdir(), directory);
  if (within.startsWith('..') || isAbsolute(within) || !basename(directory).startsWith('brief-google path Ω & '))
    throw Error('unowned test cleanup');
  rmSync(directory, { recursive: true, force: true });
});
for (const packaged of [false, true])
  for (const [platform, leaf] of [
    ['win32', 'gog.exe'],
    ['darwin', 'gog'],
  ] as const) {
    it(
      'selects ' + platform + ' helper bytes for ' + (packaged ? 'packaged resources' : 'the current worktree'),
      () => {
        state.packaged = packaged;
        expect(resolveGogBinaryPath(platform)).toBe(
          packaged ? join(process.resourcesPath, 'gog', leaf) : join(directory, 'resources/gog', leaf),
        );
      },
    );
  }
it('uses the launch worktree when Electron identifies its built entry directory as the app path', () => {
  state.root = join(directory, 'out', 'main');
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', directory);
  expect(resolveGogBinaryPath('win32')).toBe(join(directory, 'resources', 'gog', 'gog.exe'));
});
it('packaged resources win over a stale development project directory', () => {
  state.packaged = true;
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', join(directory, 'another worktree'));
  expect(resolveGogBinaryPath('win32')).toBe(join(process.resourcesPath, 'gog', 'gog.exe'));
});
// Value: protects=gate-dev-switches-at-build-time decision 5 (review finding S1: BRIEF_GOG_BINARY had no gate, so
// another program could receive the Google token); fails_when=a package that is not a development build starts
// the binary an environment name points at.
it('ignores the helper override outside a development build', () => {
  state.packaged = true;
  vi.stubEnv('BRIEF_GOG_BINARY', join(directory, 'evil', 'gog'));
  expect(resolveGogBinaryPath('darwin')).toBe(join(process.resourcesPath, 'gog', 'gog'));
});
it('honours the helper override in the development bundle', () => {
  state.packaged = true;
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', directory);
  vi.stubEnv('BRIEF_GOG_BINARY', join(directory, 'resources', 'gog', 'gog'));
  expect(resolveGogBinaryPath('darwin')).toBe(join(directory, 'resources', 'gog', 'gog'));
});
it('retains an explicit helper override as one literal path', () => {
  const override = join(directory, 'literal override & Ω.exe');
  vi.stubEnv('BRIEF_GOG_BINARY', override);
  expect(resolveGogBinaryPath('win32')).toBe(override);
});
it.runIf(process.platform === 'win32' && process.arch === 'arm64')(
  'runs the selected native helper from development and simulated packaged resources without developer PATH',
  async () => {
    const actual = join(project, 'resources/gog/gog.exe'),
      systemRoot = process.env.SystemRoot!;
    for (const packaged of [false, true]) {
      state.packaged = packaged;
      state.root = join(project, 'out', 'main');
      vi.stubEnv('BRIEF_DEV_PROJECT_DIR', project);
      if (packaged) {
        mkdirSync(join(process.resourcesPath, 'gog'), { recursive: true });
        copyFileSync(actual, join(process.resourcesPath, 'gog/gog.exe'));
      }
      const file = resolveGogBinaryPath();
      expect(require('../../../../scripts/windows/native-artifact.cjs').requireArm64(file).arch).toBe('arm64');
      const owner = startOwnedProcess({
        file,
        args: ['--version'],
        env: {
          SystemRoot: systemRoot,
          WINDIR: systemRoot,
          PATH: join(systemRoot, 'System32'),
          HOME: directory,
          USERPROFILE: directory,
          GOG_HOME: join(directory, 'helper state'),
        },
      });
      owner.child.stdin!.end();
      let output = '';
      owner.child.stdout!.on('data', (bytes) => {
        output += String(bytes);
      });
      owner.child.stderr!.resume();
      try {
        expect((await owner.result).code).toBe(0);
        expect(output).toMatch(/gog|brief|v[0-9]+\.[0-9]+/i);
      } finally {
        await owner.terminate();
      }
    }
  },
  30000,
);

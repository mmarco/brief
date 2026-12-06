import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';

const state = vi.hoisted(() => ({ packaged: false, root: '/checkout' }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.packaged;
    },
    getAppPath: () => state.root,
    getPath: () => state.root,
  },
}));
const { resolveImsgBinaryPath } = await import('./module');

let resourcesDescriptor: PropertyDescriptor | undefined;
beforeEach(() => {
  state.packaged = false;
  vi.stubEnv('BRIEF_IMSG_BINARY', '');
  vi.stubEnv('BRIEF_IMESSAGE_FIXTURE', '');
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', undefined);
  resourcesDescriptor = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  Object.defineProperty(process, 'resourcesPath', { value: '/Brief.app/Contents/Resources', configurable: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (resourcesDescriptor) Object.defineProperty(process, 'resourcesPath', resourcesDescriptor);
  else Reflect.deleteProperty(process, 'resourcesPath');
});

// Value: protects=gate-dev-switches-at-build-time decision 5 (review finding S1: BRIEF_IMSG_BINARY had no gate, so
// another program could run under Brief's Full Disk Access); fails_when=a package that is not a development build
// starts the binary an environment name points at.
describe('resolveImsgBinaryPath', () => {
  it('ignores the override outside a development build', () => {
    state.packaged = true;
    vi.stubEnv('BRIEF_IMSG_BINARY', '/evil/imsg');
    expect(resolveImsgBinaryPath()).toBe(join('/Brief.app/Contents/Resources', 'imsg', 'imsg'));
  });

  it('honours the override in the development bundle and in stock Electron', () => {
    vi.stubEnv('BRIEF_IMSG_BINARY', '/worktree/resources/imsg/imsg');
    expect(resolveImsgBinaryPath()).toBe('/worktree/resources/imsg/imsg');
    state.packaged = true;
    vi.stubEnv('BRIEF_DEV_PROJECT_DIR', '/worktree');
    expect(resolveImsgBinaryPath()).toBe('/worktree/resources/imsg/imsg');
  });
});

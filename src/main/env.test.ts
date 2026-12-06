import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/tmp', getAppPath: () => '/tmp' } }));
const { devBuildFrom, helperBinaryOverride } = await import('./env');

// Value: protects=gate-dev-switches-at-build-time decision 4 (review finding S1: a package could be put into
// development mode from its command line); fails_when=a run-time fact alone makes a build a development build.
describe('devBuildFrom', () => {
  it('is never true for a bundle built without development switches', () => {
    for (const projectDir of [undefined, '/p'])
      for (const packaged of [true, false]) expect(devBuildFrom({ compiled: false, projectDir, packaged })).toBe(false);
  });

  it('is true in the development bundle, which is packaged and has the launcher project folder', () => {
    expect(devBuildFrom({ compiled: true, projectDir: '/p', packaged: true })).toBe(true);
  });

  it('is true in stock Electron, which is not packaged', () => {
    expect(devBuildFrom({ compiled: true, projectDir: undefined, packaged: false })).toBe(true);
  });

  it('is false for a packaged bundle with no project folder, even one built with switches', () => {
    expect(devBuildFrom({ compiled: true, projectDir: undefined, packaged: true })).toBe(false);
    expect(devBuildFrom({ compiled: true, projectDir: '', packaged: true })).toBe(false);
  });
});

// Value: protects=gate-dev-switches-at-build-time decision 5 (BRIEF_GOG_BINARY and BRIEF_IMSG_BINARY had no gate);
// fails_when=a helper override applies outside a development build, or a blank value selects an empty path.
describe('helperBinaryOverride', () => {
  it('returns the override in a development build', () => {
    expect(helperBinaryOverride('BRIEF_GOG_BINARY', { env: { BRIEF_GOG_BINARY: '/w/gog' }, devBuild: true })).toBe(
      '/w/gog',
    );
  });

  it('returns nothing outside a development build', () => {
    for (const name of ['BRIEF_GOG_BINARY', 'BRIEF_IMSG_BINARY', 'BRIEF_WACLI_BINARY', 'BRIEF_OLLAMA_BINARY'] as const)
      expect(helperBinaryOverride(name, { env: { [name]: '/evil' }, devBuild: false })).toBeUndefined();
  });

  it('returns nothing for a missing, empty or blank value', () => {
    expect(helperBinaryOverride('BRIEF_IMSG_BINARY', { env: {}, devBuild: true })).toBeUndefined();
    expect(
      helperBinaryOverride('BRIEF_IMSG_BINARY', { env: { BRIEF_IMSG_BINARY: '' }, devBuild: true }),
    ).toBeUndefined();
    expect(
      helperBinaryOverride('BRIEF_IMSG_BINARY', { env: { BRIEF_IMSG_BINARY: '   ' }, devBuild: true }),
    ).toBeUndefined();
  });
});

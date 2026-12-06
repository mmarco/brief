import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const facts = vi.hoisted(() => ({ isPackaged: true, compiledForDev: false, devBuild: true }));
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return facts.isPackaged;
    },
    getAppPath: () => '/app',
  },
}));
vi.mock('./devSession.js', () => ({ compiledForDev: () => facts.compiledForDev }));
vi.mock('../../env.js', () => ({ isDevBuild: () => facts.devBuild }));
const { slacrawlBinaryPathFor, slackDevSwitches, slackFixtureOn } = await import('./binary.js');

const base = { platform: 'darwin' as const, projectDir: '/repo', resourcesPath: '/Brief.app/Contents/Resources' };

describe('slacrawlBinaryPathFor', () => {
  it('prefers the explicit override with the dev switches only', () => {
    expect(
      slacrawlBinaryPathFor({
        ...base,
        env: { BRIEF_SLACRAWL_BINARY: '/x/slacrawl', BRIEF_SLACK_FIXTURE: '1' },
        devBuild: true,
        devSwitches: true,
      }),
    ).toBe('/x/slacrawl');
    expect(
      slacrawlBinaryPathFor({
        ...base,
        env: { BRIEF_SLACRAWL_BINARY: '/x/slacrawl' },
        devBuild: false,
        devSwitches: false,
      }),
    ).not.toBe('/x/slacrawl');
    // A dev build by the launch environment alone (BRIEF_DEV_PROJECT_DIR) is not enough.
    expect(
      slacrawlBinaryPathFor({
        ...base,
        env: { BRIEF_SLACRAWL_BINARY: '/x/slacrawl' },
        devBuild: true,
        devSwitches: false,
      }),
    ).toBe(resolve(base.projectDir, 'resources', 'slacrawl', 'slacrawl'));
  });
  it('runs the fixture stub with the dev switches', () => {
    expect(
      slacrawlBinaryPathFor({ ...base, env: { BRIEF_SLACK_FIXTURE: '1' }, devBuild: true, devSwitches: true }),
    ).toBe(resolve(base.projectDir, 'seeds', 'slacrawl-fixture', 'slacrawl-stub.sh'));
  });
  it('ignores the fixture switch without them', () => {
    expect(slackFixtureOn({ BRIEF_SLACK_FIXTURE: '1' }, false)).toBe(false);
    expect(
      slacrawlBinaryPathFor({ ...base, env: { BRIEF_SLACK_FIXTURE: '1' }, devBuild: false, devSwitches: false }),
    ).toBe(join(base.resourcesPath, 'slacrawl', 'slacrawl'));
    expect(
      slacrawlBinaryPathFor({ ...base, env: { BRIEF_SLACK_FIXTURE: '1' }, devBuild: true, devSwitches: false }),
    ).toBe(resolve(base.projectDir, 'resources', 'slacrawl', 'slacrawl'));
  });
  it('uses the packaged copy in a production build', () => {
    expect(slacrawlBinaryPathFor({ ...base, env: {}, devBuild: false, devSwitches: false })).toBe(
      join(base.resourcesPath, 'slacrawl', 'slacrawl'),
    );
  });
  it('uses the checkout copy in a dev build, never the dev bundle', () => {
    expect(slacrawlBinaryPathFor({ ...base, env: {}, devBuild: true, devSwitches: true })).toBe(
      resolve(base.projectDir, 'resources', 'slacrawl', 'slacrawl'),
    );
  });
});

// Value: protects=a packaged Brief launched with BRIEF_DEV_PROJECT_DIR set never runs another slacrawl binary or keeps a Slack session unencrypted; fails_when=the override or fixture is gated on isDevBuild() alone again; why_new=the switches trusted the launch environment; seam=none
describe('Slack dev switches (BRIEF_SLACRAWL_BINARY, BRIEF_SLACK_FIXTURE)', () => {
  const env = { BRIEF_SLACK_FIXTURE: '1' };
  it('are off in a packaged app whose main bundle was not compiled for development, whatever the launch environment says', () => {
    Object.assign(facts, { isPackaged: true, compiledForDev: false, devBuild: true });
    expect(slackDevSwitches()).toBe(false);
    expect(slackFixtureOn(env)).toBe(false);
  });
  it('are on for `npm run dev` (compiled for development, dev launcher) and for stock unpackaged Electron (Playwright over `npm run build`)', () => {
    Object.assign(facts, { isPackaged: true, compiledForDev: true, devBuild: true });
    expect(slackFixtureOn(env)).toBe(true);
    Object.assign(facts, { isPackaged: true, compiledForDev: true, devBuild: false });
    expect(slackDevSwitches()).toBe(false);
    Object.assign(facts, { isPackaged: false, compiledForDev: false, devBuild: true });
    expect(slackFixtureOn(env)).toBe(true);
    expect(slackFixtureOn({})).toBe(false);
  });
});

describe('the shared dev bundle (D90 pattern)', () => {
  it('never embeds slacrawl, so adding it cannot re-sign Brief-Dev.app', () => {
    const script = readFileSync('scripts/build-dev-app.sh', 'utf8');
    expect(script).not.toMatch(/embed_helper\s+slacrawl/);
    expect(script).not.toMatch(/resources\/slacrawl/);
  });
});

it.each([
  { platform: 'win32' as const, devBuild: true, leaf: 'slacrawl.exe' },
  { platform: 'win32' as const, devBuild: false, leaf: 'slacrawl.exe' },
  { platform: 'darwin' as const, devBuild: true, leaf: 'slacrawl' },
  { platform: 'darwin' as const, devBuild: false, leaf: 'slacrawl' },
])('selects the pinned $platform leaf with devBuild=$devBuild', ({ platform, devBuild, leaf }) => {
  const env = devBuild ? {} : { BRIEF_SLACRAWL_BINARY: 'untrusted-override', BRIEF_SLACK_FIXTURE: '1' };
  const actual = slacrawlBinaryPathFor({ ...base, platform, devBuild, devSwitches: false, env });
  expect(actual).toBe(
    devBuild ? resolve(base.projectDir, 'resources', 'slacrawl', leaf) : join(base.resourcesPath, 'slacrawl', leaf),
  );
});

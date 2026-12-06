import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true, getAppPath: () => '/app' } }));
const { wacliBinaryPathFor, wacliFixtureEnv, whatsappFixtureOn } = await import('./binary.js');

const base = { platform: 'darwin' as const, projectDir: '/repo', resourcesPath: '/Brief.app/Contents/Resources' };

describe('wacliBinaryPathFor', () => {
  it('treats a blank override as no override', () => {
    expect(wacliBinaryPathFor({ ...base, env: { BRIEF_WACLI_BINARY: '  ' }, devBuild: true })).toBe(
      resolve('/repo', 'resources', 'wacli', 'wacli'),
    );
  });
  it('prefers the explicit override', () => {
    expect(
      wacliBinaryPathFor({
        ...base,
        env: { BRIEF_WACLI_BINARY: '/x/wacli', BRIEF_WHATSAPP_FIXTURE: '1' },
        devBuild: true,
      }),
    ).toBe('/x/wacli');
    // A packaged build runs only the pinned helper, whatever its environment says.
    expect(wacliBinaryPathFor({ ...base, env: { BRIEF_WACLI_BINARY: '/x/wacli' }, devBuild: false })).not.toBe(
      '/x/wacli',
    );
  });
  it('runs the fixture stub in a dev build', () => {
    expect(wacliBinaryPathFor({ ...base, env: { BRIEF_WHATSAPP_FIXTURE: '1' }, devBuild: true })).toBe(
      resolve(base.projectDir, 'seeds', 'wacli-fixture', 'wacli-stub.sh'),
    );
  });
  it('ignores the fixture switch outside dev', () => {
    expect(whatsappFixtureOn({ BRIEF_WHATSAPP_FIXTURE: '1' }, false)).toBe(false);
    expect(wacliBinaryPathFor({ ...base, env: { BRIEF_WHATSAPP_FIXTURE: '1' }, devBuild: false })).toBe(
      join(base.resourcesPath, 'wacli', 'wacli'),
    );
  });
  it('uses the packaged copy in a production build', () => {
    expect(wacliBinaryPathFor({ ...base, env: {}, devBuild: false })).toBe(join(base.resourcesPath, 'wacli', 'wacli'));
  });
  it('uses the checkout copy in a dev build, never the dev bundle', () => {
    expect(wacliBinaryPathFor({ ...base, env: {}, devBuild: true })).toBe(
      resolve(base.projectDir, 'resources', 'wacli', 'wacli'),
    );
  });
});

describe('the shared dev bundle (D90)', () => {
  it('never embeds wacli, so adding it cannot re-sign Brief-Dev.app', () => {
    const script = readFileSync('scripts/build-dev-app.sh', 'utf8');
    expect(script).not.toMatch(/embed_helper\s+wacli/);
    expect(script).not.toMatch(/resources\/wacli/);
  });
});

it.each([
  { platform: 'win32' as const, devBuild: true, leaf: 'wacli.exe' },
  { platform: 'win32' as const, devBuild: false, leaf: 'wacli.exe' },
  { platform: 'darwin' as const, devBuild: true, leaf: 'wacli' },
  { platform: 'darwin' as const, devBuild: false, leaf: 'wacli' },
])('selects the pinned $platform leaf with devBuild=$devBuild', ({ platform, devBuild, leaf }) => {
  const env = devBuild ? {} : { BRIEF_WACLI_BINARY: 'untrusted-override', BRIEF_WHATSAPP_FIXTURE: '1' };
  const actual = wacliBinaryPathFor({ ...base, platform, devBuild, env });
  expect(actual).toBe(
    devBuild ? resolve(base.projectDir, 'resources', 'wacli', leaf) : join(base.resourcesPath, 'wacli', leaf),
  );
});

// add-emoji-reactions-and-picker 6.5: the helper environment of the fixture. The child gets only WACLI_STUB_* keys,
// so Brief's BRIEF_WHATSAPP_FIXTURE_REACT reaches the fixture as WACLI_STUB_REACT.
describe('wacliFixtureEnv', () => {
  it('forwards the WACLI_STUB_* knobs and BRIEF_WHATSAPP_FIXTURE_REACT as WACLI_STUB_REACT with the fixture on', () => {
    expect(
      wacliFixtureEnv(
        {
          BRIEF_WHATSAPP_FIXTURE: '1',
          BRIEF_WHATSAPP_FIXTURE_REACT: 'lost',
          WACLI_STUB_NOW: '1',
          ANTHROPIC_API_KEY: 'sk-secret',
        },
        true,
      ),
    ).toEqual({ WACLI_STUB_NOW: '1', WACLI_STUB_REACT: 'lost' });
    // An explicit WACLI_STUB_REACT wins.
    expect(
      wacliFixtureEnv(
        { BRIEF_WHATSAPP_FIXTURE: '1', BRIEF_WHATSAPP_FIXTURE_REACT: 'lost', WACLI_STUB_REACT: 'refuse' },
        true,
      ),
    ).toEqual({ WACLI_STUB_REACT: 'refuse' });
  });
  it('forwards nothing with the fixture off', () => {
    const env = { BRIEF_WHATSAPP_FIXTURE_REACT: 'lost', WACLI_STUB_REACT: 'refuse', WACLI_STUB_NOW: '1' };
    expect(wacliFixtureEnv(env, true)).toBeUndefined();
    expect(wacliFixtureEnv({ ...env, BRIEF_WHATSAPP_FIXTURE: '1' }, false)).toBeUndefined();
  });
});

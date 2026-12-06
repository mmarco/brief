/**
 * scripts/mac/package.cjs (self-contained-mac-install D1, D8, task 2.3): its refusals before any build, and the
 * checks it runs on the built app, over recorded command output. The real run needs the "Brief Local Signing"
 * identity in the login Keychain, so it is not run here.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const pkg = require('../scripts/mac/package.cjs') as {
  HELPERS: readonly string[];
  preflight(input: { env: NodeJS.ProcessEnv; identities: () => string; outputs: readonly string[] }): string[];
  identityListed(name: string, findIdentityOutput: string): boolean;
  underBriefDev(path: string): boolean;
  underSyncFolder(path: string): boolean;
  packageOutput(env: NodeJS.ProcessEnv, home?: string): string;
  designatedRequirementProblem(output: string): string | null;
  packageBuildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  smokeLaunch(profile: string, base: NodeJS.ProcessEnv): { args: string[]; env: NodeJS.ProcessEnv };
  devSwitchesProblem(output: string): string | null;
  leafAuthority(codesignDetails: string): string | null;
  entitlementsProblem(output: string): string | null;
  isMachO(head: Buffer): boolean;
  cdhash(codesignDetails: string): string | null;
  secretsFound(
    asar: Buffer,
    literals: readonly { name: string; value: string | undefined; from?: string | undefined }[],
  ): string[];
  secretLiterals(fromFile: Record<string, string | undefined>, shellEnv: NodeJS.ProcessEnv): Literal[];
  secretScanTargets(app: string): string[];
  scanAppForSecrets(app: string, literals: readonly Literal[]): { file: string; found: string[] }[];
  builtInClientsProblem(asar: Buffer, env: NodeJS.ProcessEnv): string | null;
};

type Literal = { name: string; value: string | undefined; from: string };

const FIND_IDENTITY = `  1) 3F2A9C0D1B7E4F60A1B2C3D4E5F60718293A4B5C "Brief Local Signing"
  2) 0A1B2C3D4E5F60718293A4B5C6D7E8F901234567 "Apple Development: Someone (ABCDE12345)"
     2 valid identities found
`;

const DR_LEAF = `Executable=/x/release/mac-arm64/Brief.app/Contents/MacOS/Brief
designated => identifier "com.briefapp.app" and certificate leaf = H"8e7f6c5d4b3a29180716f5e4d3c2b1a098f7e6d5"
`;
const DR_ADHOC = `Executable=/x/Brief.app/Contents/MacOS/Brief
designated => cdhash H"4b1c0e9a7d2f3e5a6b8c9d0e1f2a3b4c5d6e7f80"
`;

const DETAILS_SIGNED = `Executable=/x/Brief.app/Contents/Resources/ollama/ollama
Identifier=ollama
Format=Mach-O thin (arm64)
CodeDirectory v=20500 size=1234 flags=0x10000(runtime) hashes=30+7 location=embedded
CDHash=a1b2c3d4e5f60718293a4b5c6d7e8f9012345678
Signature size=1712
Authority=Brief Local Signing
Signed Time=27 Oct 2026 at 08:00:00
TeamIdentifier=not set
`;
const DETAILS_ADHOC = `Executable=/x/Brief.app/Contents/Resources/gog/gog
Identifier=gog
CDHash=0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c
Signature=adhoc
TeamIdentifier=not set
`;
const DETAILS_UPSTREAM = `Executable=/x/Brief.app/Contents/Resources/imsg/imsg
Authority=Developer ID Application: Peter Steinberger (Y5PE65HELJ)
Authority=Developer ID Certification Authority
Authority=Apple Root CA
TeamIdentifier=Y5PE65HELJ
`;

const ENTITLEMENTS_XML = `Executable=/x/Brief.app/Contents/MacOS/Brief
[Dict]
	[Key] com.apple.security.cs.allow-jit
	[Value]
		[Bool] true
	[Key] com.apple.security.personal-information.addressbook
	[Value]
		[Bool] true
	[Key] com.apple.security.personal-information.calendars
	[Value]
		[Bool] true
`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'brief-mac-package-'));
  dirs.push(dir);
  return dir;
}

// Value: protects=self-contained-mac-install D8 (every helper Mach-O carries Brief's signature); fails_when=a new
// Apple native binding is copied into Contents/Resources but left out of the signed-helper check; seam=HELPERS
describe('package:mac helper list', () => {
  it('covers every Apple native binding copied into Contents/Resources', async () => {
    const { APPLE_NATIVE_BINDINGS } = await import('../src/shared/node/nativeBinding');
    for (const binding of Object.values(APPLE_NATIVE_BINDINGS))
      expect(pkg.HELPERS, binding.resource).toContain(binding.resource.split('/')[0]);
  });
});

describe('package:mac preflight', () => {
  const outputs = ['/repo/release'];

  it('refuses without CSC_NAME, before asking the Keychain', () => {
    let asked = false;
    const problems = pkg.preflight({
      env: {},
      identities: () => {
        asked = true;
        return FIND_IDENTITY;
      },
      outputs,
    });
    expect(problems).toEqual([expect.stringContaining('CSC_NAME is not set')]);
    expect(asked).toBe(false);
  });

  it('refuses an identity the Keychain does not list as a valid code-signing identity', () => {
    expect(pkg.preflight({ env: { CSC_NAME: 'Brief Signing' }, identities: () => FIND_IDENTITY, outputs })).toEqual([
      expect.stringContaining('"Brief Signing" is not a valid code-signing identity'),
    ]);
    expect(pkg.identityListed('Brief Local Signing', FIND_IDENTITY)).toBe(true);
    expect(pkg.identityListed('Brief Local', FIND_IDENTITY)).toBe(false);
    expect(pkg.identityListed('Brief Local Signing', '     0 valid identities found\n')).toBe(false);
  });

  it('passes with a listed identity and outputs outside Brief-Dev', () => {
    expect(
      pkg.preflight({ env: { CSC_NAME: 'Brief Local Signing' }, identities: () => FIND_IDENTITY, outputs }),
    ).toEqual([]);
  });

  it('refuses an output path under Brief-Dev, also through a symlink', () => {
    const home = tempDir();
    const dev = join(home, 'Library', 'Application Support', 'Brief-Dev');
    mkdirSync(join(dev, 'Brief-Dev.app'), { recursive: true });
    symlinkSync(dev, join(home, 'release'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(pkg.underBriefDev(join(dev, 'Brief-Dev.app', 'Contents'))).toBe(true);
    expect(pkg.underBriefDev(join(home, 'release', 'mac-arm64'))).toBe(true);
    expect(pkg.underBriefDev(join(home, 'repo', 'release'))).toBe(false);
    expect(
      pkg.preflight({
        env: { CSC_NAME: 'Brief Local Signing' },
        identities: () => FIND_IDENTITY,
        outputs: [join(home, 'release')],
      }),
    ).toEqual([expect.stringContaining('resolves under Brief-Dev')]);
  });

  it('refuses an output inside a synced folder, whose provider attributes break the strict signature check', () => {
    const home = tempDir();
    const dropbox = join(home, 'Library', 'CloudStorage', 'Dropbox', 'repo', 'release');
    mkdirSync(dropbox, { recursive: true });
    symlinkSync(
      join(home, 'Library', 'CloudStorage', 'Dropbox'),
      join(home, 'Dropbox'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(pkg.underSyncFolder(dropbox)).toBe(true);
    expect(pkg.underSyncFolder(join(home, 'Dropbox', 'repo', 'release'))).toBe(true);
    expect(pkg.underSyncFolder(join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'x'))).toBe(true);
    expect(pkg.underSyncFolder(join(home, 'OneDrive - Work', 'x'))).toBe(true);
    expect(pkg.underSyncFolder(join(home, 'Library', 'Caches', 'Brief', 'package'))).toBe(false);
    expect(
      pkg.preflight({ env: { CSC_NAME: 'Brief Local Signing' }, identities: () => FIND_IDENTITY, outputs: [dropbox] }),
    ).toEqual([expect.stringContaining('is inside a synced folder')]);
  });

  it('builds into the user Caches folder unless BRIEF_PACKAGE_OUTPUT names another', () => {
    expect(pkg.packageOutput({}, '/Users/me')).toBe(join('/Users/me', 'Library', 'Caches', 'Brief', 'package'));
    expect(pkg.packageOutput({ BRIEF_PACKAGE_OUTPUT: '/Volumes/Build/brief' }, '/Users/me')).toBe(
      '/Volumes/Build/brief',
    );
    expect(pkg.packageOutput({ BRIEF_PACKAGE_OUTPUT: '  ' }, '/Users/me')).toBe(
      join('/Users/me', 'Library', 'Caches', 'Brief', 'package'),
    );
  });

  it('exits non-zero with the reason when run without CSC_NAME', () => {
    const env = { ...process.env };
    delete env.CSC_NAME;
    const run = spawnSync(process.execPath, ['scripts/mac/package.cjs'], { env, encoding: 'utf8' });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain('CSC_NAME is not set');
    expect(run.stdout).not.toContain('electron-vite');
  });
});

describe('package:mac verification', () => {
  it('requires a certificate-leaf designated requirement, never a cdhash', () => {
    expect(pkg.designatedRequirementProblem(DR_LEAF)).toBeNull();
    expect(pkg.designatedRequirementProblem(DR_ADHOC)).toMatch(/cdhash/);
    expect(pkg.designatedRequirementProblem('Executable=/x\n')).toMatch(/certificate leaf/);
  });

  it("reads a signature's leaf authority, and none for ad-hoc", () => {
    expect(pkg.leafAuthority(DETAILS_SIGNED)).toBe('Brief Local Signing');
    expect(pkg.leafAuthority(DETAILS_UPSTREAM)).toBe('Developer ID Application: Peter Steinberger (Y5PE65HELJ)');
    expect(pkg.leafAuthority(DETAILS_ADHOC)).toBeNull();
    expect(pkg.cdhash(DETAILS_SIGNED)).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f9012345678');
    expect(pkg.cdhash('Executable=/x\n')).toBeNull();
  });

  it('requires both personal-information entitlements', () => {
    expect(pkg.entitlementsProblem(ENTITLEMENTS_XML)).toBeNull();
    expect(
      pkg.entitlementsProblem(
        ENTITLEMENTS_XML.replace('personal-information.calendars', 'personal-information.location'),
      ),
    ).toMatch(/calendars/);
  });

  it('recognizes Mach-O files by their magic', () => {
    expect(pkg.isMachO(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))).toBe(true);
    expect(pkg.isMachO(Buffer.from([0xca, 0xfe, 0xba, 0xbe]))).toBe(true);
    expect(pkg.isMachO(Buffer.from('#!/b'))).toBe(false);
    expect(pkg.isMachO(Buffer.from([0xcf]))).toBe(false);
  });

  it('finds key-shaped strings and the .env key values in app.asar, naming only what matched', () => {
    const literals = [{ name: 'LLMAPI_API_KEY', value: 'llm-0123456789abcdef' }];
    expect(pkg.secretsFound(Buffer.from('const a = "harmless";'), literals)).toEqual([]);
    const leaked = pkg.secretsFound(
      Buffer.from('x="sk-ant-api03-ABCDEFGHIJKLMN" y="llm-0123456789abcdef" z="ya29.a0AfBxyz0123456789"'),
      literals,
    );
    expect(leaked).toEqual([
      'an Anthropic key (sk-ant-…)',
      'LLMAPI_API_KEY from .env',
      'a Google access token (ya29.)',
    ]);
    expect(leaked.join(' ')).not.toContain('0123456789abcdef');
    // An unset or trivially short value is not searched for.
    expect(pkg.secretsFound(Buffer.from('abc'), [{ name: 'LLMAPI_API_KEY', value: 'abc' }])).toEqual([]);
    expect(pkg.secretsFound(Buffer.from('abc'), [{ name: 'LLMAPI_API_KEY', value: undefined }])).toEqual([]);
  });

  it("ignores the dev fixtures' placeholder tokens, but still finds a real-shaped one beside them", () => {
    const fixture = Buffer.from(
      'const FIXTURE_SESSION = { token: "xoxc-fixture-token", cookie: "xoxd-fixture-cookie" };',
    );
    expect(pkg.secretsFound(fixture, [])).toEqual([]);
    expect(pkg.secretsFound(Buffer.concat([fixture, Buffer.from(' t="xoxc-1234567890-abcdefghij"')]), [])).toEqual([
      'a Slack token (xox…)',
    ]);
  });

  // Value: protects=self-contained-mac-install "No key, token or OAuth secret value crosses to app.asar" (D8);
  // fails_when=a Slack token, Google refresh token or a shell-only key ships unnoticed, or a found value is printed;
  // seam=secretsFound / secretLiterals
  it('finds Slack tokens and Google refresh tokens, and keys from the shell environment as well as .env', () => {
    const slack = 'xoxb-1234567890-abcdefghij';
    const refresh = '1//0' + 'gA1b2C3d4E5f6G7h8I9j0KLMNOP';
    const leaked = pkg.secretsFound(Buffer.from(`a="${slack}" b="${refresh}"`), []);
    expect(leaked).toEqual(['a Slack token (xox…)', 'a Google refresh token (1//0…)']);
    expect(leaked.join(' ')).not.toContain(slack);
    expect(leaked.join(' ')).not.toContain(refresh);
    expect(pkg.secretsFound(Buffer.from('ya29.short xoxb-short 1//0short sk-ant-short'), [])).toEqual([]);

    const literals = pkg.secretLiterals(
      { ANTHROPIC_API_KEY: 'file-anthropic-value-123' },
      { LLMAPI_API_KEY: 'shell-llmapi-value-456', ANTHROPIC_API_KEY: 'shell-anthropic-value-789', PATH: '/bin' },
    );
    expect(literals).toEqual([
      { name: 'ANTHROPIC_API_KEY', value: 'file-anthropic-value-123', from: '.env' },
      { name: 'ANTHROPIC_API_KEY', value: 'shell-anthropic-value-789', from: 'the environment' },
      { name: 'LLMAPI_API_KEY', value: 'shell-llmapi-value-456', from: 'the environment' },
    ]);
    expect(pkg.secretsFound(Buffer.from('k="shell-llmapi-value-456"'), literals)).toEqual([
      'LLMAPI_API_KEY from the environment',
    ]);
  });

  it('scans app.asar, app.asar.unpacked and the text files in Contents/Resources, skipping binaries', () => {
    const app = mkdtempSync(join(tmpdir(), 'brief-pkg-scan-'));
    dirs.push(app);
    const resources = join(app, 'Contents', 'Resources');
    mkdirSync(join(resources, 'app.asar.unpacked', 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(resources, 'ollama'), { recursive: true });
    const machO = (text: string) => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from(text)]);
    writeFileSync(join(resources, 'app.asar'), 'clean bundle');
    writeFileSync(join(resources, 'app.asar.unpacked', 'node_modules', 'x', 'index.js'), 't="xoxp-1234567890-abcdef"');
    writeFileSync(
      join(resources, 'app.asar.unpacked', 'node_modules', 'x', 'x.node'),
      machO('sk-ant-api03-ABCDEFGHIJKL'),
    );
    writeFileSync(join(resources, 'app-update.json'), '{"k":"shell-llmapi-value-456"}');
    writeFileSync(join(resources, 'Info.plist'), '<string>clean</string>');
    writeFileSync(join(resources, 'notes.txt'), 'sk-ant-api03-ABCDEFGHIJKL');
    writeFileSync(join(resources, 'icon.icns'), 'sk-ant-api03-ABCDEFGHIJKL');
    writeFileSync(join(resources, 'ollama', 'config.json'), 'sk-ant-api03-ABCDEFGHIJKL');

    const rel = (file: string) =>
      file
        .slice(app.length + 1)
        .split(sep)
        .join('/');
    expect(pkg.secretScanTargets(app).map(rel).sort()).toEqual([
      'Contents/Resources/Info.plist',
      'Contents/Resources/app-update.json',
      'Contents/Resources/app.asar',
      'Contents/Resources/app.asar.unpacked/node_modules/x/index.js',
      'Contents/Resources/notes.txt',
    ]);
    const literals = [{ name: 'LLMAPI_API_KEY', value: 'shell-llmapi-value-456', from: 'the environment' }];
    const findings = pkg.scanAppForSecrets(app, literals);
    expect(findings.map((finding) => ({ ...finding, file: finding.file.split(sep).join('/') }))).toEqual([
      { file: 'Contents/Resources/app-update.json', found: ['LLMAPI_API_KEY from the environment'] },
      { file: 'Contents/Resources/app.asar.unpacked/node_modules/x/index.js', found: ['a Slack token (xox…)'] },
      { file: 'Contents/Resources/notes.txt', found: ['an Anthropic key (sk-ant-…)'] },
    ]);
    expect(JSON.stringify(findings)).not.toMatch(/shell-llmapi-value|xoxp-1234|ABCDEFGHIJKL/);
  });

  it('expects the built-in client IDs exactly when they were configured', () => {
    const env = { BRIEF_GMAIL_OAUTH_CLIENT_ID: 'g-123.apps.googleusercontent.com', BRIEF_MICROSOFT_CLIENT_ID: '' };
    expect(
      pkg.builtInClientsProblem(Buffer.from('{"googleClientId":"g-123.apps.googleusercontent.com"}'), env),
    ).toBeNull();
    expect(pkg.builtInClientsProblem(Buffer.from('{"googleClientId":null}'), env)).toMatch(
      /BRIEF_GMAIL_OAUTH_CLIENT_ID/,
    );
  });
});

describe('development switches (gate-dev-switches-at-build-time)', () => {
  it('never builds a package with development switches', () => {
    expect(pkg.packageBuildEnv({ BRIEF_BUILD_DEV_SWITCHES: '1', PATH: '/bin' })).toEqual({
      PATH: '/bin',
      BRIEF_PACKAGE_OAUTH: '1',
    });
  });

  it('runs the smoke check with a development argument and a binary override present', () => {
    const launch = pkg.smokeLaunch('/tmp/brief-smoke-x', { PATH: '/bin', HOME: '/Users/x' });
    expect(launch.args).toEqual([
      '--brief-smoke',
      '--user-data-dir=/tmp/brief-smoke-x',
      '--brief-env=BRIEF_DEV_PROJECT_DIR=/tmp/brief-smoke-x',
    ]);
    expect(launch.env).toEqual({ PATH: '/bin', HOME: '/Users/x', BRIEF_GOG_BINARY: '/usr/bin/false' });
  });

  it('passes only when the packaged app reports development switches off', () => {
    const lines = (state: string) =>
      `[smoke] better-sqlite3 ok\n[smoke] development-switches ${state}\n[smoke] passed\n`;
    expect(pkg.devSwitchesProblem(lines('off'))).toBeNull();
    expect(pkg.devSwitchesProblem(lines('on'))).toMatch(/development switches are on/);
    expect(pkg.devSwitchesProblem('[smoke] better-sqlite3 ok\n[smoke] passed\n')).toMatch(/did not report/);
  });
});

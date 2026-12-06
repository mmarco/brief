'use strict';
/**
 * `npm run package:mac` (self-contained-mac-install D1, D2, D8): builds a
 * signed Apple Silicon DMG of Brief.app that installs on another Mac.
 *
 *   1. Refuses unless CSC_NAME names a valid code-signing identity in the
 *      Keychain ("Brief Local Signing", docs/BUILD.md) and no output path
 *      resolves under Brief-Dev: this never rebuilds, re-signs or moves the
 *      shared dev bundle.
 *   2. Loads the builder's `.env` (resolveDotenvFile), runs `electron-vite
 *      build` with BRIEF_PACKAGE_OAUTH=1 so main carries the OAuth clients
 *      and never with development switches (packageBuildEnv), then
 *      `electron-builder --mac dmg --arm64`, never publishing.
 *   3. Verifies the result and fails on the first miss: deep strict codesign,
 *      a certificate-leaf designated requirement, one authority across every
 *      helper Mach-O, both personal-information entitlements, a `--brief-smoke`
 *      launch that also reports development switches off while a
 *      `--brief-env` argument and a binary override are present, no key or token in app.asar, app.asar.unpacked or the text
 *      files of Contents/Resources (key-shaped strings, and the exact
 *      ANTHROPIC_API_KEY / LLMAPI_API_KEY values from .env and the shell),
 *      and Brief-Dev.app's CDHash unchanged.
 *
 * The checks are pure functions over command output, exported for
 * tests/macPackage.test.ts. No secret value is ever printed.
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { parseEnv } = require('node:util');
const { runCommand } = require('../dev.cjs');
const {
  verifyWacliSource,
  verifyPackagedWacliSource,
  verifyMacWacliInput,
  writeWacliDownloads,
} = require('../wacli-source-release.cjs');

const ROOT = path.resolve(__dirname, '../..');
const BRIEF_DEV_APP = path.join(os.homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
/** Contents/Resources folders whose Mach-O files must carry Brief's own signature. */
const HELPERS = [
  'imsg',
  'gog',
  'wacli',
  'slacrawl',
  'ollama',
  'llama-prism',
  // One folder per Apple native binding (APPLE_NATIVE_BINDINGS in src/shared/node/nativeBinding.ts).
  'apple-contacts',
  'apple-calendar',
  'mac-web-auth',
];
const ENTITLEMENTS = [
  'com.apple.security.personal-information.calendars',
  'com.apple.security.personal-information.addressbook',
];
const SMOKE_TIMEOUT_MS = 60_000;

// ─── preflight ────────────────────────────────────────────────────────────

/** Whether `security find-identity -v -p codesigning` lists exactly this identity name. */
function identityListed(name, findIdentityOutput) {
  return findIdentityOutput.split('\n').some((line) => /^\s*\d+\)\s+[0-9A-F]{40}\s+"(.*)"/.exec(line)?.[1] === name);
}

/** A path with any symlink in its existing part resolved; the missing tail is kept as written. */
function realTarget(target) {
  let existing = path.resolve(target);
  const rest = [];
  while (!fs.existsSync(existing) && path.dirname(existing) !== existing) {
    rest.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync(existing), ...rest);
}

/** Whether a path, following any symlink in its existing part, lies in a Brief-Dev folder or bundle. */
function underBriefDev(target) {
  return realTarget(target)
    .split(path.sep)
    .some((part) => part === 'Brief-Dev' || part === 'Brief-Dev.app');
}

/**
 * Whether a path lies in a synced folder (Dropbox, iCloud Drive, OneDrive, Google Drive). Their file providers tag
 * folders with attributes that `codesign --verify --strict` refuses as detritus, so the app is never built there.
 */
function underSyncFolder(target) {
  const parts = realTarget(target).split(path.sep);
  const real = parts.join('/');
  if (/\/Library\/(CloudStorage|Mobile Documents)\//.test(real + '/')) return true;
  return parts.some((part) => /^(Dropbox|OneDrive|Google Drive|iCloud Drive)( |$)/.test(part));
}

/** Where the app and DMG are built: BRIEF_PACKAGE_OUTPUT, else the user's Caches folder, never synced. */
function packageOutput(env, home = os.homedir()) {
  return env.BRIEF_PACKAGE_OUTPUT?.trim() || path.join(home, 'Library', 'Caches', 'Brief', 'package');
}

/** Every reason not to build, in order; the Keychain is asked only once CSC_NAME is set. */
function preflight({ env, identities, outputs }) {
  const name = env.CSC_NAME?.trim();
  if (!name)
    return [
      'CSC_NAME is not set. Set it to the name of your self-signed code-signing certificate, e.g. ' +
        'CSC_NAME="Brief Local Signing" npm run package:mac (docs/BUILD.md, Production packaging).',
    ];
  const problems = [];
  if (!identityListed(name, identities()))
    problems.push(
      `"${name}" is not a valid code-signing identity in your Keychain (security find-identity -v -p codesigning). ` +
        'Create it and trust it for code signing as docs/BUILD.md describes.',
    );
  for (const output of outputs) {
    if (underBriefDev(output))
      problems.push(
        `Output path ${output} resolves under Brief-Dev; the dev bundle must never be rebuilt or re-signed.`,
      );
    if (underSyncFolder(output))
      problems.push(
        `Output path ${output} is inside a synced folder, whose attributes break the signature check; ` +
          'set BRIEF_PACKAGE_OUTPUT to a local folder (docs/BUILD.md, Production packaging).',
      );
  }
  return problems;
}

// ─── verification ─────────────────────────────────────────────────────────

/** `codesign -d -r-`: the requirement must name the certificate, never a cdhash (ad-hoc). */
function designatedRequirementProblem(output) {
  const line = output.split('\n').find((l) => l.startsWith('designated =>')) ?? '';
  if (/\bcdhash\b/.test(line)) return 'the designated requirement is a cdhash: the app is ad-hoc signed';
  if (!/certificate leaf/.test(line)) return 'the designated requirement does not name a certificate leaf';
  return null;
}

/** The first `Authority=` of `codesign -dvvv` (the signing certificate), or null when ad-hoc or unsigned. */
function leafAuthority(details) {
  return /^Authority=(.+)$/m.exec(details)?.[1]?.trim() ?? null;
}

function cdhash(details) {
  return /^CDHash=([0-9a-f]+)$/m.exec(details)?.[1] ?? null;
}

/** `codesign -d --entitlements -`: both personal-information keys must be present. */
function entitlementsProblem(output) {
  const missing = ENTITLEMENTS.filter((key) => !output.includes(key));
  return missing.length ? `missing entitlements: ${missing.join(', ')}` : null;
}

const MACH_O_MAGIC = new Set(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe', 'bebafeca']);
function isMachO(head) {
  return head.length >= 4 && MACH_O_MAGIC.has(head.subarray(0, 4).toString('hex'));
}

const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{10,}/, 'an Anthropic key (sk-ant-…)'],
  [/ya29\.[A-Za-z0-9_-]{10,}/, 'a Google access token (ya29.)'],
  [/xox[abcdeposr]-[A-Za-z0-9-]{10,}/, 'a Slack token (xox…)'],
  [/1\/\/0[A-Za-z0-9_-]{20,}/, 'a Google refresh token (1//0…)'],
];
/** The cloud keys whose exact values must never ship. */
const SECRET_KEY_NAMES = ['ANTHROPIC_API_KEY', 'LLMAPI_API_KEY'];

/** What in a bundled file looks like a key or token: names only, never the value. */
/**
 * Whether `pattern` matches a real-shaped secret. The dev fixtures' placeholders (`xoxc-fixture-token`) ship in the
 * main bundle and are not secrets, so a match naming "fixture" does not count.
 */
function matchesSecret(pattern, text) {
  for (const match of text.matchAll(new RegExp(pattern.source, 'g'))) if (!/fixture/i.test(match[0])) return true;
  return false;
}

function secretsFound(content, literals) {
  const text = content.toString('latin1');
  const found = [];
  if (matchesSecret(SECRET_PATTERNS[0][0], text)) found.push(SECRET_PATTERNS[0][1]);
  for (const { name, value, from } of literals)
    if (value && value.trim().length >= 8 && text.includes(value.trim())) found.push(`${name} from ${from ?? '.env'}`);
  for (const [pattern, label] of SECRET_PATTERNS.slice(1)) if (matchesSecret(pattern, text)) found.push(label);
  return found;
}

/** The exact key values to look for: each name from the builder's `.env` and from the shell, both when they differ. */
function secretLiterals(fromFile, shellEnv) {
  return SECRET_KEY_NAMES.flatMap((name) => {
    const file = fromFile[name]?.trim();
    const shell = shellEnv[name]?.trim();
    return [
      ...(file ? [{ name, value: file, from: '.env' }] : []),
      ...(shell && shell !== file ? [{ name, value: shell, from: 'the environment' }] : []),
    ];
  });
}

const RESOURCE_TEXT = /\.(json|js|cjs|mjs|txt|plist)$/;

function startsMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    return fs.readSync(fd, head, 0, 4, 0) === 4 && isMachO(head);
  } finally {
    fs.closeSync(fd);
  }
}

function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(full);
    return entry.isFile() ? [full] : [];
  });
}

/**
 * Every bundled file that could carry a key: app.asar, everything in app.asar.unpacked but Mach-O binaries, and the
 * text files (json, js, cjs, mjs, txt, plist) directly in Contents/Resources. Helper folders hold only binaries.
 */
function secretScanTargets(app) {
  const resources = path.join(app, 'Contents', 'Resources');
  const asar = path.join(resources, 'app.asar');
  const unpacked = filesUnder(path.join(resources, 'app.asar.unpacked')).filter((file) => !startsMachO(file));
  const text = fs.existsSync(resources)
    ? fs
        .readdirSync(resources, { withFileTypes: true })
        .filter((entry) => entry.isFile() && RESOURCE_TEXT.test(entry.name))
        .map((entry) => path.join(resources, entry.name))
    : [];
  return [...(fs.existsSync(asar) ? [asar] : []), ...unpacked, ...text].sort();
}

/** Each scanned file with what it holds, by relative path and kind only: no value is ever returned. */
function scanAppForSecrets(app, literals) {
  return secretScanTargets(app).flatMap((file) => {
    const found = secretsFound(fs.readFileSync(file), literals);
    return found.length ? [{ file: path.relative(app, file), found }] : [];
  });
}

/** D8: each configured client ID is in the main bundle (a missing one means the define did not apply). */
function builtInClientsProblem(asar, env) {
  const text = asar.toString('latin1');
  const missing = ['BRIEF_GMAIL_OAUTH_CLIENT_ID', 'BRIEF_MICROSOFT_CLIENT_ID'].filter((name) => {
    const value = env[name]?.trim();
    return value && !text.includes(value);
  });
  return missing.length ? `configured but not built in: ${missing.join(', ')}` : null;
}

/**
 * The build step's environment: the OAuth clients on, and never a request for development switches
 * (electron.vite.config.ts, devSwitchesDefine), whatever the builder's shell or `.env` holds.
 */
function packageBuildEnv(env) {
  const out = { ...env, BRIEF_PACKAGE_OAUTH: '1' };
  delete out.BRIEF_BUILD_DEV_SWITCHES;
  return out;
}

/**
 * The smoke run's arguments and environment. It carries a development argument and a binary override on
 * purpose: a package must ignore the first and remove the second (src/main/devSwitches.ts).
 */
function smokeLaunch(profile, base) {
  return {
    args: ['--brief-smoke', `--user-data-dir=${profile}`, `--brief-env=BRIEF_DEV_PROJECT_DIR=${profile}`],
    env: { ...base, BRIEF_GOG_BINARY: '/usr/bin/false' },
  };
}

/** The smoke output must say that development switches are off (src/main/smokeBoot.ts, devSwitchesLine). */
function devSwitchesProblem(output) {
  if (output.includes('[smoke] development-switches off')) return null;
  if (output.includes('[smoke] development-switches on'))
    return 'development switches are on in the packaged app: it honoured --brief-env or kept a development name';
  return 'the packaged app did not report its development switches';
}

// ─── the run ──────────────────────────────────────────────────────────────

function capture(file, args) {
  const run = spawnSync(file, args, { encoding: 'utf8' });
  return { status: run.status ?? 1, output: `${run.stdout ?? ''}${run.stderr ?? ''}` };
}

function machOFiles(dir) {
  return filesUnder(dir).filter(startsMachO);
}

function briefDevCdhash() {
  return fs.existsSync(BRIEF_DEV_APP) ? cdhash(capture('codesign', ['-dvvv', BRIEF_DEV_APP]).output) : null;
}

/** The post-build checks, each printed; throws at the first that fails. */
function verify(app, { literals, env, devCdhashBefore }) {
  const pass = (label) => console.log(`[mac-package] passed: ${label}`);
  const fail = (label, why) => {
    throw Error(`${label}: ${why}`);
  };

  const deep = capture('codesign', ['--verify', '--deep', '--strict', app]);
  if (deep.status !== 0) fail('codesign --verify --deep --strict', deep.output.trim());
  pass('codesign --verify --deep --strict');

  const dr = designatedRequirementProblem(capture('codesign', ['-d', '-r-', app]).output);
  if (dr) fail('designated requirement', dr);
  pass('designated requirement names a certificate leaf');

  const authority = leafAuthority(capture('codesign', ['-dvvv', app]).output);
  if (!authority) fail('app authority', 'Brief.app has no signing authority');
  const helpers = HELPERS.flatMap((name) => machOFiles(path.join(app, 'Contents', 'Resources', name)));
  if (!helpers.length) fail('helper authority', 'no helper Mach-O files found under Contents/Resources');
  for (const file of helpers) {
    const own = leafAuthority(capture('codesign', ['-dvvv', file]).output);
    if (own !== authority)
      fail('helper authority', `${path.relative(app, file)} is signed by ${own ?? 'nobody (ad-hoc)'}`);
  }
  pass(`${helpers.length} helper Mach-O files signed by "${authority}"`);

  const ent = entitlementsProblem(capture('codesign', ['-d', '--entitlements', '-', app]).output);
  if (ent) fail('entitlements', ent);
  pass('entitlements include Calendars and Contacts');

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-smoke-'));
  try {
    const launch = smokeLaunch(profile, { PATH: process.env.PATH, HOME: os.homedir() });
    const smoke = spawnSync(path.join(app, 'Contents', 'MacOS', 'Brief'), launch.args, {
      encoding: 'utf8',
      timeout: SMOKE_TIMEOUT_MS,
      env: launch.env,
    });
    if (smoke.status !== 0)
      fail('--brief-smoke', `${smoke.error?.message ?? `exit ${smoke.status}`}\n${smoke.stdout}${smoke.stderr}`.trim());
    const switches = devSwitchesProblem(`${smoke.stdout}${smoke.stderr}`);
    if (switches) fail('development switches', switches);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
  pass('--brief-smoke loads better-sqlite3, sqlite-vec and every Apple native binding');
  pass('development switches are off with --brief-env and BRIEF_GOG_BINARY present');

  const leaked = scanAppForSecrets(app, literals);
  if (leaked.length)
    fail('secret scan', leaked.map(({ file, found }) => `${file} contains ${found.join(', ')}`).join('; '));
  pass('app.asar, app.asar.unpacked and Resources text files hold no API key or token');
  const asar = fs.readFileSync(path.join(app, 'Contents', 'Resources', 'app.asar'));
  const clients = builtInClientsProblem(asar, env);
  if (clients) fail('built-in OAuth clients', clients);
  pass('built-in OAuth clients match the configured ones');

  const devCdhashAfter = briefDevCdhash();
  if (devCdhashBefore !== devCdhashAfter) fail('Brief-Dev.app', 'its CDHash changed during the build');
  pass(devCdhashBefore ? 'Brief-Dev.app CDHash unchanged' : 'no Brief-Dev.app on this Mac');
}

async function main() {
  const OUTPUT = packageOutput(process.env);
  const APP = path.join(OUTPUT, 'mac-arm64', 'Brief.app');
  const problems = preflight({
    env: process.env,
    identities: () => capture('security', ['find-identity', '-v', '-p', 'codesigning']).output,
    outputs: [OUTPUT, APP],
  });
  if (problems.length) throw Error(problems.join('\n'));
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Package on an Apple Silicon Mac');
  verifyWacliSource(path.join(ROOT, 'release/wacli-sources/darwin-arm64'), 'darwin-arm64');
  verifyMacWacliInput(path.join(ROOT, 'resources'));

  const { resolveDotenvFile } = await import('../../src/main/dotenv.ts');
  const dotenv = resolveDotenvFile(ROOT);
  // Before .env is loaded: the shell's own values, which may differ from the file's.
  const shellEnv = { ...process.env };
  const fromFile = dotenv ? parseEnv(fs.readFileSync(dotenv.path, 'utf8')) : {};
  if (dotenv) process.loadEnvFile(dotenv.path);
  console.log(`[mac-package] .env: ${dotenv ? `${dotenv.from} (${dotenv.path})` : 'none'}`);
  const env = packageBuildEnv(process.env);
  const literals = secretLiterals(fromFile, shellEnv);

  const devCdhashBefore = briefDevCdhash();
  const bin = (name) => path.join(ROOT, 'node_modules', '.bin', name);
  const built = await runCommand({ file: bin('electron-vite'), args: ['build'], cwd: ROOT, env });
  if (built !== 0) return built;
  const packaged = await runCommand({
    file: bin('electron-builder'),
    args: ['--mac', 'dmg', '--arm64', '--publish', 'never', `--config.directories.output=${OUTPUT}`],
    cwd: ROOT,
    env,
  });
  if (packaged !== 0) return packaged;

  verify(APP, { literals, env, devCdhashBefore });
  const version = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  const dmg = path.join(OUTPUT, `Brief-${version}-arm64.dmg`);
  if (!fs.existsSync(dmg)) throw Error(`expected ${dmg} was not produced`);
  const source = verifyPackagedWacliSource(path.join(APP, 'Contents', 'Resources'), 'darwin-arm64');
  writeWacliDownloads(dmg, source);
  console.log(`[mac-package] ${dmg}: every check passed`);
  return 0;
}

module.exports = {
  HELPERS,
  packageBuildEnv,
  smokeLaunch,
  devSwitchesProblem,
  preflight,
  identityListed,
  underBriefDev,
  underSyncFolder,
  packageOutput,
  designatedRequirementProblem,
  leafAuthority,
  cdhash,
  entitlementsProblem,
  isMachO,
  secretsFound,
  secretLiterals,
  secretScanTargets,
  scanAppForSecrets,
  builtInClientsProblem,
  main,
};
if (require.main === module)
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`[mac-package] ${error.message}`);
      process.exitCode = 1;
    });

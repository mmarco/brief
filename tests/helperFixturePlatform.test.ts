import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDevFixtures } from '../src/main/devFixtures';
import { spawnOwned } from '../src/shared/node/ownedProcess';
import { WacliClient } from '../src/connectors/whatsapp/wacli-client';
import { SlacrawlClient } from '../src/connectors/slack/slacrawl-client';
import { fakeSlacrawl, FIXTURE_SESSION } from '../src/connectors/slack/test-fixtures';
import { fakeWacli } from '../src/connectors/whatsapp/test-fixtures';
const require = createRequire(import.meta.url);
const { planFixtureLaunch, createFixtureSpawn } = require('./fixtures/helper-launch.cjs');
const dirs: string[] = [];
function store(): string {
  const d = mkdtempSync(join(tmpdir(), 'brief-helper-fixture-'));
  dirs.push(d);
  mkdirSync(join(d, 'store'));
  return join(d, 'store');
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
describe('portable helper fixture transport', () => {
  it('passes Unicode and shell-looking arguments literally and preserves the Darwin wrapper', () => {
    const args = ['hello é', '& touch injected', '"quoted"', 'trailing\\'];
    const env = { HOME: 'isolated', TOKEN: 'fixture-only' };
    const win = planFixtureLaunch({ kind: 'wacli', args, env, platform: 'win32', root: process.cwd() });
    expect(win).toMatchObject({
      file: process.execPath,
      args: [resolve('seeds/wacli-fixture/wacli-stub.mjs'), ...args],
      shell: false,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(env).toEqual({ HOME: 'isolated', TOKEN: 'fixture-only' });
    expect(planFixtureLaunch({ kind: 'wacli', args, env, platform: 'darwin', root: process.cwd() })).toMatchObject({
      file: resolve('seeds/wacli-fixture/wacli-stub.sh'),
      args,
      env,
      shell: false,
    });
    expect(() =>
      planFixtureLaunch({ kind: 'google-calendar', args: [], env, platform: 'win32', root: process.cwd() }),
    ).toThrow(/fixture/);
  });
  it('preserves real WhatsApp JSON framing, account schema, EOF and cancellation', async () => {
    const stub = new WacliClient({
      binaryPath: resolve('seeds/wacli-fixture/wacli-stub.sh'),
      storeDir: store(),
      fixtureEnv: { WACLI_STUB_QR_MS: '0', WACLI_STUB_NOW: '1790000000000' },
      spawnFn: createFixtureSpawn({ kind: 'wacli', platform: 'win32', spawn: spawnOwned }),
    });
    const fake = new WacliClient({
      binaryPath: '/fake/wacli',
      storeDir: store(),
      fixtureEnv: { WACLI_STUB_QR_MS: '0', WACLI_STUB_NOW: '1790000000000' },
      spawnFn: fakeWacli().spawnFn,
    });
    expect(await stub.status()).toEqual(await fake.status());
    const events: string[] = [];
    await stub.pair({ onEvent: (e) => events.push(e.event) });
    await fake.pair({});
    expect(await stub.status()).toEqual(await fake.status());
    expect(events).toContain('qr_code');
    expect(events).toContain('connected');
    const abort = new AbortController();
    abort.abort();
    await expect(stub.syncOnce({ signal: abort.signal })).rejects.toThrow();
  });
  it('preserves Slack auth schema and nonzero provider failures', async () => {
    const common = { session: FIXTURE_SESSION, fixtureEnv: { SLACRAWL_STUB_NOW: '1790000000000' } };
    const stub = new SlacrawlClient({
      ...common,
      binaryPath: resolve('seeds/slacrawl-fixture/slacrawl-stub.sh'),
      storeDir: store(),
      spawnFn: createFixtureSpawn({ kind: 'slacrawl', platform: 'win32', spawn: spawnOwned }),
    });
    const fake = new SlacrawlClient({
      ...common,
      binaryPath: '/fake/slacrawl',
      storeDir: store(),
      spawnFn: fakeSlacrawl().spawnFn,
    });
    expect(await stub.authTest()).toEqual(await fake.authTest());
    const bad = new SlacrawlClient({
      ...common,
      binaryPath: resolve('seeds/slacrawl-fixture/slacrawl-stub.sh'),
      storeDir: store(),
      fixtureEnv: { SLACRAWL_STUB_SCENARIO: 'offline' },
      spawnFn: createFixtureSpawn({ kind: 'slacrawl', platform: 'win32', spawn: spawnOwned }),
    });
    await expect(bad.authTest()).rejects.toThrow();
  });
  it('runs Gmail through Node with the existing fixture schema and isolated knobs', async () => {
    const d = store();
    const env = { ...process.env, GOG_HOME: d, GOG_ACCESS_TOKEN: 'fixture-access-token', GOG_STUB_FAIL: '99' };
    const { defaultSpawn } = await import('../src/connectors/gmail/gog-process');
    const run = createFixtureSpawn({ kind: 'gog', platform: 'win32', spawn: spawnOwned });
    const p = planFixtureLaunch({ kind: 'gog', args: [], env, platform: 'win32', root: process.cwd() });
    expect(p.file).toBe(process.execPath);
    const child = run('fixture', ['api', 'call', 'gmail', 'v1', 'users.getProfile', '--params', '{}'], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString();
    });
    child.stdin.end();
    const code = await new Promise<number>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ emailAddress: 'fixture-user@gmail.com', messagesTotal: 2 });
    writeFileSync(join(d, 'knobs.sh'), 'GOG_STUB_FAIL=3\n');
    const fail = run('fixture', [], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    fail.stdin.end();
    expect(await new Promise<number>((resolve) => fail.once('close', resolve))).toBe(3);
    expect(defaultSpawn).toBeTypeOf('function');
  });
});

it('exposes Node fixture transport only through the existing enabled development fixtures', () => {
  const off = createDevFixtures({});
  expect(off.helperSpawn!('wacli')).toBeUndefined();
  expect(off.helperSpawn!('slacrawl')).toBeUndefined();
  const on = createDevFixtures({ BRIEF_WHATSAPP_FIXTURE: '1', BRIEF_SLACK_FIXTURE: '1' });
  expect(typeof on.helperSpawn!('wacli')).toBe(process.platform === 'win32' ? 'function' : 'undefined');
  expect(typeof on.helperSpawn!('slacrawl')).toBe(process.platform === 'win32' ? 'function' : 'undefined');
});

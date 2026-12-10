/**
 * The dev fixtures (task 13.3): one module owns every BRIEF_*_FIXTURE switch
 * and fake, and production code sees none of it unless a composition root
 * installed it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDevFixtures, gmailFixtureStatePath } from './devFixtures';
import { devFixtures, installDevFixtures, requireDevFixtures } from './devFixturePort';

const dirs: string[] = [];
const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'brief-devfixtures-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  installDevFixtures(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the port', () => {
  it('reports no fixture until a composition root installs one', () => {
    expect(devFixtures()).toBeNull();
    expect(() => requireDevFixtures()).toThrow('dev-fixtures-unavailable');
    const fixtures = createDevFixtures({});
    installDevFixtures(fixtures);
    expect(devFixtures()).toBe(fixtures);
  });
});

describe('the switches', () => {
  const vault = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault');
  it('are off with no variable set', () => {
    const f = createDevFixtures({});
    expect(f.obsidianVault()).toBeNull();
  });
  it('read the variables they always read', () => {
    expect(createDevFixtures({ BRIEF_OBSIDIAN_FIXTURE: '1' }).obsidianVault()).toBe(vault);
  });
  it('are read when asked, not when created', () => {
    const env: NodeJS.ProcessEnv = {};
    const f = createDevFixtures(env);
    env.BRIEF_OBSIDIAN_FIXTURE = '1';
    expect(f.obsidianVault()).toBe(vault);
  });
});

describe('the Messages handoff launcher (complete-uat-ws08-compose-sending D8)', () => {
  // Value: protects=the WS-08 rule that a fixture run never opens Messages: Reply in Messages and new group handoffs are
  // recorded as {kind, at} lines in the profile instead; fails_when=the recorder exists outside BRIEF_IMESSAGE_FIXTURE=1,
  // writes anything but kind and time, or launches; why_new=complete-uat-ws08-compose-sending D8
  it('messages launcher records handoffs only in the fixture', async () => {
    const profile = tempDir();
    const log = join(profile, 'fixture-messages-handoffs.jsonl');
    for (const env of [{}, { BRIEF_IMESSAGE_FIXTURE: '0' }, { BRIEF_IMESSAGE_FIXTURE: 'yes' }])
      expect(createDevFixtures(env).messagesLauncher(profile, 'reply')).toBeUndefined();
    const env: NodeJS.ProcessEnv = {};
    const fixtures = createDevFixtures(env);
    env.BRIEF_IMESSAGE_FIXTURE = '1';
    const before = Date.now();
    await fixtures.messagesLauncher(profile, 'reply')!();
    await fixtures.messagesLauncher(profile, 'group')!();
    await fixtures.messagesLauncher(profile, 'batch')!();
    const lines = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; at: number });
    expect(lines.map((line) => line.kind)).toEqual(['reply', 'group', 'batch']);
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual(['at', 'kind']);
      expect(line.at).toBeGreaterThanOrEqual(before);
      expect(line.at).toBeLessThanOrEqual(Date.now());
    }
  });
});

describe('BRIEF_GMAIL_FIXTURE_STATE (add-browser-session-sources task 17.1)', () => {
  // Value: protects=the kept fixture Gmail is used only in fixture mode and only with an absolute path;
  // fails_when=the switch works without the Gmail fixture or takes a relative path; why_new=task 17.1; seam=none
  it('is an absolute file, read only while the Gmail fixture is on', () => {
    expect(gmailFixtureStatePath({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STATE: '/tmp/gmail.json' })).toBe(
      '/tmp/gmail.json',
    );
    expect(gmailFixtureStatePath({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STATE: 'gmail.json' })).toBeNull();
    expect(
      gmailFixtureStatePath({ BRIEF_GMAIL_FIXTURE: '0', BRIEF_GMAIL_FIXTURE_STATE: '/tmp/gmail.json' }),
    ).toBeNull();
    expect(gmailFixtureStatePath({ BRIEF_GMAIL_FIXTURE_STATE: '/tmp/gmail.json' })).toBeNull();
    expect(gmailFixtureStatePath({ BRIEF_GMAIL_FIXTURE: '1' })).toBeNull();
  });
});

describe('Gmail fixture mailbox persistence', () => {
  it('keeps an unopened second mailbox when the default mailbox changes after a relaunch', async () => {
    const statePath = join(tempDir(), 'gmail-state.json');
    const env = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STATE: statePath };
    const hook = () =>
      (
        globalThis as typeof globalThis & {
          __briefBrowserFixture?: { addGmailMessage(email: string, message: { id: string; subject: string }): void };
        }
      ).__briefBrowserFixture!;
    const saved = () =>
      (JSON.parse(readFileSync(statePath, 'utf8')) as { mailboxes: Record<string, unknown> }).mailboxes;

    const first = await createDevFixtures(env).browserFixtures();
    try {
      hook().addGmailMessage('second@example.com', { id: 'second-kept', subject: 'Keep this message' });
    } finally {
      await first.close();
    }
    const secondMailbox = saved()['second@example.com'];
    expect(secondMailbox).toBeDefined();

    const relaunched = await createDevFixtures(env).browserFixtures();
    try {
      hook().addGmailMessage('fixture-user@gmail.com', { id: 'default-changed', subject: 'Change default' });
    } finally {
      await relaunched.close();
    }
    expect(saved()['second@example.com']).toEqual(secondMailbox);
  });
});

describe('compose knobs (complete-uat-ws08-compose-sending D8)', () => {
  const ALL_GMAIL =
    'save-fail,send-lost,send-lost-unsent,send-lost-gone,check-fail,send-hang,lossy-draft,lossy-changed';

  // Value: protects=each BRIEF_GMAIL_FIXTURE_COMPOSE value reaches main's fakes,
  // which answer the provider's own calls that way; fails_when=a value is dropped, an unknown one is accepted, or a fake
  // writes before a save-fail or sends on send-lost-unsent; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  // Gmail knows only check-fail.
  it('BRIEF_GMAIL_FIXTURE_COMPOSE forces compose outcomes; anything else is ignored', async () => {
    const gmail = (value: string) =>
      [
        ...createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_COMPOSE: value }).gmailComposeOutcomes(),
      ].sort();
    expect(gmail(ALL_GMAIL)).toEqual(['check-fail']);
    expect(gmail(' check-fail , bogus')).toEqual(['check-fail']);
    expect(gmail(' send-lost , bogus,lossy-draft')).toEqual([]);
    expect(gmail('sometimes')).toEqual([]);
  });

  // Value: protects=a stray compose knob on a run without the source fixture changes nothing; fails_when=either knob is
  // read while its fixture is off; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('compose knobs do nothing without the fixture', () => {
    const env = {
      BRIEF_GMAIL_FIXTURE_COMPOSE: ALL_GMAIL,
    } as NodeJS.ProcessEnv;
    const off = createDevFixtures(env);
    expect(off.gmailComposeOutcomes().size).toBe(0);
    expect(createDevFixtures({ ...env, BRIEF_GMAIL_FIXTURE: '0' }).gmailComposeOutcomes().size).toBe(0);
  });
});

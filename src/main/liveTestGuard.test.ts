/**
 * add-personal-test-profiles task 7.1: the live test send guard (design D12, specs/live-test-send-guard). Every case
 * uses reserved example values and files in the temporary folder, never a contributor's profile.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LIVE_TEST_GUARD_ENV,
  PERSONAL_ROOT_ENV,
  createLiveTestGuard,
  defaultLiveTestRoot,
  installLiveTestGuard,
  liveTestGuardState,
  liveTestActionRefusal,
  liveTestSendRefusal,
  normalizePhone,
  normalizeAddress,
  uninstallLiveTestGuard,
  type LiveTestGuardOptions,
} from './liveTestGuard';
import { ignoresCase } from '../shared/node/pathContainment';
import { PERSONAL_PROFILE_MARKER, personalProfileMarkerText } from '../shared/node/personalProfileMarker';

const made: string[] = [];
afterEach(() => {
  uninstallLiveTestGuard();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-live-guard-')));
  made.push(dir);
  return dir;
}

const DECISIONS = {
  version: 1,
  sourceProfile: '/Users/example/Library/Application Support/Brief-Dev',
  sampleFraction: 0.1,
  fixtureSourceKinds: ['gmail'],
  liveSendSourceKinds: ['gmail', 'outlook-mail', 'imessage', 'whatsapp', 'slack', 'teams'],
  allowlist: [
    { role: 'email', sourceKind: 'gmail', value: 'Friend@Example.com' },
    { role: 'email-two', sourceKind: 'gmail', value: 'second@example.com' },
    { role: 'phone', sourceKind: 'imessage', value: '+1 (202) 555-0142' },
    { role: 'chat-phone', sourceKind: 'whatsapp', value: '202-555-0143' },
    { role: 'slack-friend', sourceKind: 'slack', value: 'Friend Example', providerId: 'U0000000002' },
    { role: 'slack-named', sourceKind: 'slack', value: 'U0000000009' },
    { role: 'slack-self', sourceKind: 'slack', value: 'self' },
    { role: 'teams-friend', sourceKind: 'teams', value: 'Friend Example', providerId: '8:orgid:AAAA-0001' },
  ],
  sendLimit: 3,
};

/** Writes `content` as a decisions file with `mode` and returns its path. */
function decisionsFile(dir: string, content: unknown = DECISIONS, mode = 0o600, name = 'decisions.json'): string {
  const path = join(dir, name);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  chmodSync(path, mode);
  return path;
}

interface Built {
  guard: ReturnType<typeof createLiveTestGuard>;
  lines: string[];
}
function build(options: Partial<LiveTestGuardOptions> & { userData?: string } = {}): Built {
  const lines: string[] = [];
  const root = options.liveRoot ?? join(tempDir(), 'personal', 'live');
  const guard = createLiveTestGuard({
    compiled: true,
    userData: options.userData ?? join(tempDir(), 'ordinary-profile'),
    env: {},
    liveRoot: root,
    now: () => new Date('2026-12-16T10:00:00.000Z'),
    log: (line) => lines.push(line),
    ...options,
  });
  return { guard, lines };
}
/** A guard that a decisions file named by the development name activates. */
function named(content: unknown = DECISIONS, mode = 0o600): Built {
  return build({ env: { [LIVE_TEST_GUARD_ENV]: decisionsFile(tempDir(), content, mode) } });
}
/** A live profile under a temporary owned root, with `content` as its decisions (none when undefined). */
function liveProfile(content?: unknown): { root: string; live: string; owned: string } {
  const owned = join(tempDir(), 'personal');
  const live = join(owned, 'live');
  mkdirSync(live, { recursive: true });
  if (content !== undefined) decisionsFile(owned, content);
  return { root: live, live, owned };
}

describe('recipient forms', () => {
  it('normalizes an address by case, plus-tag and display-name form', () => {
    expect(normalizeAddress('Friend@Example.com')).toBe('friend@example.com');
    expect(normalizeAddress('friend+tests@example.com')).toBe('friend@example.com');
    expect(normalizeAddress('"Friend Example" <FRIEND@example.com>')).toBe('friend@example.com');
    expect(normalizeAddress('mailto:friend@example.com')).toBe('friend@example.com');
    expect(normalizeAddress('no address')).toBeNull();
  });

  it('normalizes a phone number to its digits; a national number of 10 digits gets the country code 1', () => {
    for (const form of ['+1 202 555 0142', '(202) 555-0142', '202.555.0142', '12025550142', '001 202 555 0142'])
      expect(normalizePhone(form), form).toBe('12025550142');
    expect(normalizePhone('+44 20 555 0142')).toBe('44205550142');
    // A number with its own country code never gets a second one.
    expect(normalizePhone('+47 5550 0143')).toBe('4755500143');
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('matching (an active guard with a valid allowlist)', () => {
  it('dispatches a mail send to one allowlisted recipient', () => {
    const { guard } = named();
    expect(
      guard.check({ sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] }),
    ).toBeNull();
  });

  it('refuses a mail send with an allowlisted recipient and a copy recipient outside the allowlist', () => {
    const { guard } = named();
    expect(
      guard.check({
        sourceKind: 'gmail',
        conversation: 'mail',
        recipients: ['friend@example.com', 'stranger@example.com'],
        self: [],
      }),
    ).toBe('live-test-recipient-refused');
  });

  it('matches an address written in another case, with a plus-tag or in display-name form', () => {
    const { guard } = named();
    expect(
      guard.check({
        sourceKind: 'gmail',
        conversation: 'mail',
        recipients: ['FRIEND@EXAMPLE.COM', 'friend+run@example.com', 'Second <second@example.com>'],
        self: [],
      }),
    ).toBeNull();
  });

  it('matches a recipient phone number with its country code in any format to an entry with or without +1', () => {
    const { guard } = named({ ...DECISIONS, sendLimit: 10 });
    for (const form of ['+12025550142', '+1 (202) 555-0142', '001 202 555 0142'])
      expect(
        guard.check({ sourceKind: 'imessage', conversation: 'direct', recipients: [form], self: [] }),
        form,
      ).toBeNull();
    // The entry `202-555-0143` has no country code; the app sends the number in E.164 or as a WhatsApp user id.
    for (const form of ['12025550143@s.whatsapp.net', '+12025550143'])
      expect(
        guard.check({ sourceKind: 'whatsapp', conversation: 'direct', recipients: [form], self: [] }),
        form,
      ).toBeNull();
  });

  it('refuses a recipient phone number without a country code instead of guessing one', () => {
    const { guard } = named({ ...DECISIONS, sendLimit: 10 });
    for (const form of ['(202) 555-0142', '202 555 0142', '12025550142'])
      expect(guard.check({ sourceKind: 'imessage', conversation: 'direct', recipients: [form], self: [] }), form).toBe(
        'live-test-recipient-refused',
      );
  });

  it('refuses a WhatsApp send to a number that the allowlist holds only for iMessage', () => {
    const { guard } = named();
    expect(
      guard.check({ sourceKind: 'whatsapp', conversation: 'direct', recipients: ['+1 202 555 0142'], self: [] }),
    ).toBe('live-test-recipient-refused');
  });

  it('refuses a mail entry for another mail source kind', () => {
    const { guard } = named();
    expect(
      guard.check({ sourceKind: 'outlook-mail', conversation: 'mail', recipients: ['friend@example.com'], self: [] }),
    ).toBe('live-test-recipient-refused');
  });

  it('dispatches a send to the account own conversation only with a self entry for that source kind', () => {
    const { guard } = named();
    expect(
      guard.check({ sourceKind: 'slack', conversation: 'direct', recipients: ['U0000000001'], self: ['U0000000001'] }),
    ).toBeNull();
    expect(
      guard.check({
        sourceKind: 'teams',
        conversation: 'direct',
        recipients: ['8:orgid:self'],
        self: ['8:orgid:self'],
      }),
    ).toBe('live-test-recipient-refused');
  });

  it('matches a Slack or Teams member by provider id only; a name alone never matches', () => {
    const { guard } = named({ ...DECISIONS, sendLimit: 10 });
    expect(
      guard.check({ sourceKind: 'slack', conversation: 'direct', recipients: ['U0000000002'], self: [] }),
    ).toBeNull();
    expect(guard.check({ sourceKind: 'slack', conversation: 'direct', recipients: ['Friend Example'], self: [] })).toBe(
      'live-test-recipient-refused',
    );
    // An entry without a provider id matches nothing, even a recipient equal to its value.
    expect(guard.check({ sourceKind: 'slack', conversation: 'direct', recipients: ['U0000000009'], self: [] })).toBe(
      'live-test-recipient-refused',
    );
    expect(
      guard.check({ sourceKind: 'teams', conversation: 'direct', recipients: ['8:orgid:aaaa-0001'], self: [] }),
    ).toBeNull();
  });

  it('refuses a chat send to a group conversation, also when every stored member is allowlisted', () => {
    const { guard } = named({ ...DECISIONS, sendLimit: 10 });
    for (const kind of ['imessage', 'whatsapp', 'slack', 'teams'] as const)
      expect(guard.check({ sourceKind: kind, conversation: 'group', recipients: [], self: [] }), kind).toBe(
        'live-test-recipient-refused',
      );
    expect(
      guard.check({ sourceKind: 'slack', conversation: 'group', recipients: ['U0000000002'], self: ['U0000000001'] }),
    ).toBe('live-test-recipient-refused');
  });

  it('refuses a chat send to a conversation with more than one other member', () => {
    const { guard } = named({ ...DECISIONS, sendLimit: 10 });
    expect(
      guard.check({
        sourceKind: 'slack',
        conversation: 'direct',
        recipients: ['U0000000001', 'U0000000002', 'U0000000003'],
        self: ['U0000000001'],
      }),
    ).toBe('live-test-recipient-refused');
    // Two allowlisted members are still two other members.
    const two = {
      ...DECISIONS,
      allowlist: [
        ...DECISIONS.allowlist,
        { role: 'slack-two', sourceKind: 'slack', value: 'Two', providerId: 'U0000000003' },
      ],
    };
    expect(
      named(two).guard.check({
        sourceKind: 'slack',
        conversation: 'direct',
        recipients: ['U0000000002', 'U0000000003'],
        self: [],
      }),
    ).toBe('live-test-recipient-refused');
  });

  it('dispatches a direct conversation whose member list holds the account and one allowlisted member', () => {
    const { guard } = named();
    expect(
      guard.check({
        sourceKind: 'slack',
        conversation: 'direct',
        recipients: ['U0000000001', 'U0000000002'],
        self: ['U0000000001'],
      }),
    ).toBeNull();
  });

  it('dispatches mail to several recipients when each to, cc and bcc recipient is allowlisted', () => {
    const { guard } = named();
    expect(
      guard.check({
        sourceKind: 'gmail',
        conversation: 'mail',
        recipients: ['friend@example.com', 'second@example.com'],
        self: [],
      }),
    ).toBeNull();
  });

  it('refuses a send whose conversation does not fit its source kind', () => {
    const { guard } = named({ ...DECISIONS, sendLimit: 10 });
    expect(
      guard.check({ sourceKind: 'gmail', conversation: 'direct', recipients: ['friend@example.com'], self: [] }),
    ).toBe('live-test-recipient-refused');
    expect(guard.check({ sourceKind: 'slack', conversation: 'mail', recipients: ['U0000000002'], self: [] })).toBe(
      'live-test-recipient-refused',
    );
  });

  it('refuses a send with no recipient, or with a recipient that has no form', () => {
    const { guard } = named();
    expect(guard.check({ sourceKind: 'gmail', conversation: 'mail', recipients: [], self: [] })).toBe(
      'live-test-recipient-refused',
    );
    expect(
      guard.check({ sourceKind: 'imessage', conversation: 'direct', recipients: ['not a number'], self: [] }),
    ).toBe('live-test-recipient-refused');
  });
});

describe('an allowlist that cannot be trusted', () => {
  const invalid = 'live-test-allowlist-invalid';
  const send = { sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] } as const;

  it('refuses every send when the named decisions file is missing', () => {
    const { guard } = build({ env: { [LIVE_TEST_GUARD_ENV]: join(tempDir(), 'absent.json') } });
    expect(guard.check(send)).toBe(invalid);
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: false });
  });

  it('refuses every send when the file is not JSON', () => {
    expect(named('{ not json').guard.check(send)).toBe(invalid);
  });

  it('refuses every send when an entry has no source kind or no value', () => {
    const noKind = { ...DECISIONS, allowlist: [{ role: 'email', value: 'friend@example.com' }] };
    const noValue = { ...DECISIONS, allowlist: [{ role: 'email', sourceKind: 'gmail' }] };
    expect(named(noKind).guard.check(send)).toBe(invalid);
    expect(named(noValue).guard.check(send)).toBe(invalid);
  });

  it('refuses every send when the allowlist is empty', () => {
    expect(named({ ...DECISIONS, allowlist: [] }).guard.check(send)).toBe(invalid);
  });

  it('refuses every send when the file mode is not 0600', () => {
    expect(named(DECISIONS, 0o644).guard.check(send)).toBe(invalid);
  });
});

describe('the limit of sends in one app run', () => {
  const send = { sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] } as const;

  it('refuses the next send after the limit, also to an allowlisted recipient', () => {
    const { guard } = named();
    for (let n = 0; n < 3; n += 1) expect(guard.check(send)).toBeNull();
    expect(guard.check(send)).toBe('live-test-send-limit');
  });

  it('counts dispatched sends only', () => {
    const { guard } = named();
    expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBe('live-test-recipient-refused');
    for (let n = 0; n < 3; n += 1) expect(guard.check(send)).toBeNull();
    expect(guard.state().dispatched).toBe(3);
  });

  it('starts at zero in a new app run', () => {
    const file = decisionsFile(tempDir());
    const first = build({ env: { [LIVE_TEST_GUARD_ENV]: file } }).guard;
    for (let n = 0; n < 3; n += 1) first.check(send);
    expect(first.check(send)).toBe('live-test-send-limit');
    const second = build({ env: { [LIVE_TEST_GUARD_ENV]: file } }).guard;
    expect(second.state().dispatched).toBe(0);
    expect(second.check(send)).toBeNull();
  });
});

describe('activation', () => {
  const send = { sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] } as const;

  it('defaults the live root to Brief-Validation/personal/live', () => {
    expect(defaultLiveTestRoot('/Users/example')).toBe(
      '/Users/example/Library/Application Support/Brief-Validation/personal/live',
    );
  });

  it('is active on a live profile with the decisions file of the owned root', () => {
    const { root, live } = liveProfile(DECISIONS);
    const { guard } = build({ liveRoot: root, userData: live });
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: true, limit: 3 });
    expect(guard.check(send)).toBeNull();
  });

  it('is active on a profile inside the live directory reached through a link', () => {
    const { root } = liveProfile(DECISIONS);
    const link = join(tempDir(), 'link-to-live');
    symlinkSync(root, link);
    expect(build({ liveRoot: root, userData: link }).guard.state().active).toBe(true);
  });

  it('is active and refuses a stranger on a case variant of the live directory where the file system ignores case', () => {
    const { root, owned } = liveProfile(DECISIONS);
    const variant = join(owned, 'LIVE');
    const { guard } = build({ liveRoot: root, userData: variant });
    expect(guard.state().active).toBe(ignoresCase());
    if (!ignoresCase()) return;
    expect(guard.state().allowlistValid).toBe(true);
    expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBe('live-test-recipient-refused');
    // The variant of the owned root too.
    const upper = join(owned.replace(/personal$/, 'PERSONAL'), 'live');
    expect(build({ liveRoot: root, userData: upper }).guard.state()).toMatchObject({
      active: true,
      allowlistValid: true,
    });
  });

  it('refuses every send on a live profile without a decisions file', () => {
    const { root, live } = liveProfile();
    expect(build({ liveRoot: root, userData: live }).guard.check(send)).toBe('live-test-allowlist-invalid');
  });

  it('stays active and refuses every send on a live profile when the environment names no allowlist', () => {
    const { root, live } = liveProfile(DECISIONS);
    for (const value of ['', '0', 'off', join(tempDir(), 'other.json')]) {
      const { guard } = build({ liveRoot: root, userData: live, env: { [LIVE_TEST_GUARD_ENV]: value } });
      expect(guard.state().active, value).toBe(true);
      expect(guard.check(send), value).toBe('live-test-allowlist-invalid');
    }
  });

  it('accepts on a live profile an environment value that names the owned decisions file', () => {
    const { root, live, owned } = liveProfile(DECISIONS);
    const env = { [LIVE_TEST_GUARD_ENV]: join(owned, 'decisions.json') };
    expect(build({ liveRoot: root, userData: live, env }).guard.check(send)).toBeNull();
  });

  it('has no effect on an ordinary profile without the development name', () => {
    const { guard, lines } = build();
    expect(guard.state()).toEqual({ active: false, allowlistValid: false, entries: {}, limit: null, dispatched: 0 });
    for (let n = 0; n < 10; n += 1) expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBeNull();
    expect(lines).toEqual([]);
  });

  it('is a no-op in a build without development switches, on a live profile and with the name', () => {
    const { root, live } = liveProfile('{ not json');
    const env = { [LIVE_TEST_GUARD_ENV]: join(tempDir(), 'absent.json') };
    const { guard, lines } = build({ compiled: false, liveRoot: root, userData: live, env });
    expect(guard.state().active).toBe(false);
    expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBeNull();
    expect(lines).toEqual([]);
  });
});

describe('a profile with the live profile marker outside the live directory (a copy or a rename)', () => {
  const send = { sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] } as const;
  /** A copy of a live profile at another path: a directory with the marker of `kind`. */
  function copied(kind: 'live' | 'run' = 'live'): string {
    const dir = join(tempDir(), 'live-backup');
    mkdirSync(dir);
    writeFileSync(join(dir, PERSONAL_PROFILE_MARKER), personalProfileMarkerText(kind));
    return dir;
  }

  it('is active and reads the decisions file of the default owned root', () => {
    const { root } = liveProfile(DECISIONS);
    const { guard } = build({ liveRoot: root, userData: copied() });
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: true, limit: 3 });
    expect(guard.check(send)).toBeNull();
    expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBe('live-test-recipient-refused');
  });

  it('refuses every send when no owned root has a decisions file', () => {
    const { root } = liveProfile();
    const { guard } = build({ liveRoot: root, userData: copied() });
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: false });
    expect(guard.check(send)).toBe('live-test-allowlist-invalid');
  });

  it('reads the decisions file of a generated owned root when the default root has none', () => {
    const { root } = liveProfile();
    const generated = join(tempDir(), 'Brief-Validation', 'personal');
    mkdirSync(generated, { recursive: true });
    decisionsFile(generated, DECISIONS);
    const { guard } = build({ liveRoot: root, userData: copied(), env: { [PERSONAL_ROOT_ENV]: generated } });
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: true });
  });

  it('stays active and refuses every send when the environment names another decisions file', () => {
    const { root } = liveProfile(DECISIONS);
    const env = { [LIVE_TEST_GUARD_ENV]: decisionsFile(tempDir()) };
    const { guard } = build({ liveRoot: root, userData: copied(), env });
    expect(guard.state().active).toBe(true);
    expect(guard.check(send)).toBe('live-test-allowlist-invalid');
  });

  it('is active on a marker file that is not valid, and inactive on a run clone marker', () => {
    const { root } = liveProfile(DECISIONS);
    const broken = join(tempDir(), 'broken');
    mkdirSync(broken);
    writeFileSync(join(broken, PERSONAL_PROFILE_MARKER), '{ not json');
    expect(build({ liveRoot: root, userData: broken }).guard.state().active).toBe(true);
    expect(build({ liveRoot: root, userData: copied('run') }).guard.state().active).toBe(false);
  });

  it('is a no-op in a build without development switches', () => {
    const { root } = liveProfile(DECISIONS);
    const { guard } = build({ compiled: false, liveRoot: root, userData: copied() });
    expect(guard.state().active).toBe(false);
  });
});

describe('a generated owned root in the temporary folder (BRIEF_PERSONAL_ROOT)', () => {
  const send = { sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] } as const;
  /** An owned root `<temp>/Brief-Validation/personal` with a live profile and `content` as its decisions. */
  function generatedRoot(content?: unknown, base = tempDir()): { root: string; live: string } {
    const root = join(base, 'Brief-Validation', 'personal');
    const live = join(root, 'live');
    mkdirSync(live, { recursive: true });
    if (content !== undefined) decisionsFile(root, content);
    return { root, live };
  }

  it('makes `<root>/live` a live profile and reads `<root>/decisions.json`', () => {
    const { root, live } = generatedRoot(DECISIONS);
    const { guard } = build({ userData: live, env: { [PERSONAL_ROOT_ENV]: root } });
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: true, limit: 3 });
    expect(guard.check(send)).toBeNull();
    expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBe('live-test-recipient-refused');
  });

  it('refuses every send on the generated live profile without a decisions file', () => {
    const { root, live } = generatedRoot();
    expect(build({ userData: live, env: { [PERSONAL_ROOT_ENV]: root } }).guard.check(send)).toBe(
      'live-test-allowlist-invalid',
    );
  });

  it('ignores a root outside the temporary folder', () => {
    const temp = tempDir();
    const { root, live } = generatedRoot(DECISIONS);
    // The temporary folder of this case is another directory, so the root is outside it.
    const { guard } = build({ userData: live, env: { [PERSONAL_ROOT_ENV]: root }, tempRoot: temp });
    expect(guard.state().active).toBe(false);
  });

  it('ignores the temporary folder itself and a root with another name', () => {
    const base = tempDir();
    const { live } = generatedRoot(DECISIONS, base);
    for (const value of [base, join(base, 'Brief-Validation'), join(base, 'Brief-Validation', 'personal', 'live')]) {
      const { guard } = build({ userData: live, env: { [PERSONAL_ROOT_ENV]: value }, tempRoot: base });
      expect(guard.state().active, value).toBe(false);
    }
  });

  it('keeps the default live root active: the value never turns the guard off for a live profile', () => {
    const { root: liveRoot, live } = liveProfile(DECISIONS);
    const generated = generatedRoot(DECISIONS);
    const { guard } = build({ liveRoot, userData: live, env: { [PERSONAL_ROOT_ENV]: generated.root } });
    expect(guard.state()).toMatchObject({ active: true, allowlistValid: true });
  });

  it('is a no-op in a build without development switches', () => {
    const { root, live } = generatedRoot(DECISIONS);
    const { guard } = build({ compiled: false, userData: live, env: { [PERSONAL_ROOT_ENV]: root } });
    expect(guard.state().active).toBe(false);
    expect(guard.check({ ...send, recipients: ['stranger@example.com'] })).toBeNull();
  });
});

describe('the guard state and the development log', () => {
  it('reports the state by counts only, never a value', () => {
    const { guard } = named();
    const state = guard.state();
    expect(state).toEqual({
      active: true,
      allowlistValid: true,
      entries: { gmail: 2, imessage: 1, whatsapp: 1, slack: 3, teams: 1 },
      limit: 3,
      dispatched: 0,
    });
    const text = JSON.stringify(state);
    for (const entry of DECISIONS.allowlist) expect(text).not.toContain(entry.value);
  });

  it('writes one line per decision with the time, the source kind and the role or the reason', () => {
    const { guard, lines } = named();
    guard.check({ sourceKind: 'gmail', conversation: 'mail', recipients: ['friend@example.com'], self: [] });
    guard.check({ sourceKind: 'gmail', conversation: 'mail', recipients: ['stranger@example.com'], self: [] });
    expect(lines).toEqual([
      '[live-test-guard] 2026-12-16T10:00:00.000Z gmail allowed email',
      '[live-test-guard] 2026-12-16T10:00:00.000Z gmail refused live-test-recipient-refused',
    ]);
  });

  it('writes no recipient and no text in a line', () => {
    const { guard, lines } = named();
    const recipients = ['friend@example.com', 'stranger@example.com', '+1 202 555 0142', 'U0000000002'];
    guard.check({ sourceKind: 'gmail', conversation: 'mail', recipients: recipients.slice(0, 2), self: [] });
    guard.check({ sourceKind: 'imessage', conversation: 'direct', recipients: [recipients[2]!], self: [] });
    guard.check({ sourceKind: 'slack', conversation: 'direct', recipients: [recipients[3]!], self: [] });
    expect(lines).toHaveLength(3);
    for (const line of lines)
      for (const value of [...recipients, '2025550142', 'example.com', 'Friend']) expect(line).not.toContain(value);
  });
});

describe('the installed guard of the app run', () => {
  it('has no effect while no guard is installed', () => {
    expect(
      liveTestSendRefusal({
        sourceKind: 'gmail',
        conversation: 'mail',
        recipients: ['stranger@example.com'],
        self: [],
      }),
    ).toBeNull();
    expect(liveTestGuardState().active).toBe(false);
  });

  it('answers through the installed guard and exposes its state to the main process', () => {
    const file = decisionsFile(tempDir());
    installLiveTestGuard({
      userData: join(tempDir(), 'ordinary-profile'),
      env: { [LIVE_TEST_GUARD_ENV]: file },
      log: () => undefined,
    });
    expect(
      liveTestSendRefusal({
        sourceKind: 'gmail',
        conversation: 'mail',
        recipients: ['stranger@example.com'],
        self: [],
      }),
    ).toBe('live-test-recipient-refused');
    const exposed = (globalThis as { __briefLiveTestGuard?: () => unknown }).__briefLiveTestGuard;
    expect(exposed?.()).toMatchObject({ active: true, allowlistValid: true });
    uninstallLiveTestGuard();
    expect((globalThis as { __briefLiveTestGuard?: unknown }).__briefLiveTestGuard).toBeUndefined();
  });
});

describe('actions in a conversation (reactions, edits, deletes, read marks)', () => {
  const allowed = {
    sourceKind: 'slack',
    conversation: 'direct',
    recipients: ['U0000000002'],
    self: ['U0000000001'],
  } as const;
  const stranger = {
    sourceKind: 'slack',
    conversation: 'direct',
    recipients: ['U0000000002', 'U0000000003'],
    self: [],
  } as const;

  it('applies the conversation rule and never counts against the send limit', () => {
    const { guard, lines } = named({ ...DECISIONS, sendLimit: 1 });
    for (let n = 0; n < 4; n += 1) expect(guard.checkAction(allowed)).toBeNull();
    expect(guard.checkAction(stranger)).toBe('live-test-recipient-refused');
    expect(guard.state().dispatched).toBe(0);
    expect(guard.check(allowed)).toBeNull();
    expect(guard.check(allowed)).toBe('live-test-send-limit');
    expect(guard.checkAction(allowed)).toBeNull();
    expect(lines[0]).toBe('[live-test-guard] 2026-12-16T10:00:00.000Z slack action allowed slack-friend');
    expect(lines[4]).toBe(
      '[live-test-guard] 2026-12-16T10:00:00.000Z slack action refused live-test-recipient-refused',
    );
  });

  it('refuses every action when the allowlist cannot be trusted', () => {
    expect(named({ ...DECISIONS, allowlist: [] }).guard.checkAction(allowed)).toBe('live-test-allowlist-invalid');
  });

  it('has no effect on an ordinary profile, and none through the installed guard while none is installed', () => {
    const { guard, lines } = build();
    expect(guard.checkAction(stranger)).toBeNull();
    expect(lines).toEqual([]);
    expect(liveTestActionRefusal(stranger)).toBeNull();
  });
});

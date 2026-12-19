/**
 * The opt-in real-account check runner (add-browser-session-sources tasks 2.8 and 12.3). It runs only on a profile
 * folder outside the real Brief data folders and prints counts only. Every source kind, the sign-in session,
 * `--diagnose` and `--observe` run here against the fixture pages of fixture mode and the test Chromium.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CHECK_OUTPUT,
  CHECK_SOURCES,
  CheckRefusedError,
  parseCheckArgs,
  realBriefDataFolders,
  refuseRealProfile,
  identityCheck,
  runCheck,
  type CheckContext,
  type CheckLaunch,
  type CheckSource,
} from '../scripts/browser-session-check';
import { describeBody, describeValue, maskPath } from '../scripts/lib/browserSessionCheck/structure';
import { CHECK_SOURCE_KINDS } from '../scripts/lib/browserSessionCheck/sources';
import { icloudGroupFieldKinds } from '../scripts/lib/browserSessionCheck/apple';
import { withKeepNamesHelper } from '../scripts/lib/browserSessionCheck/keepNames';
import { summarizeWhatsappProbe } from '../scripts/lib/browserSessionCheck/whatsappProbe';
import { attachBrowser } from '../src/shared/node/browser-session/attach';
import {
  TEST_CHROMIUM_ARGS,
  startTestChromium,
  testChromiumPath,
} from '../src/shared/node/browser-session/testing/chromium';
import { startFixturePageServer } from '../src/shared/node/browser-session/testing/fixturePageServer';
import { headlessOnly, quitVisibleChrome } from '../src/main/browser-session/testing/fakes';
import { createDevFixtures } from '../src/main/devFixtures';
import type { BrowserProvider } from '../src/shared/web/browserSession';
import { ownWhatsappChat, type WaFixtureChat } from '../src/connectors/whatsapp/browser/__fixtures__/whatsappWeb';
import type { MailMessageFault } from '../src/connectors/apple-mail/browser/__fixtures__/mailWeb';

let home: string;
let real: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'brief-check-home-'));
  real = join(home, 'Library', 'Application Support', 'Brief');
  mkdirSync(join(real, 'browser-profile'), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (line: string) => out.push(line), stderr: (line: string) => err.push(line) };
};

const ownedProfile = (): string => mkdtempSync(join(tmpdir(), 'brief-check-profile-'));

/** An approved recipients file in the test's own home folder, which `afterEach` removes. */
const recipientsFile = (lists: Record<string, string[]>): string => {
  const file = join(home, `recipients-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify(lists));
  return file;
};

const contextFor = (profile: string, launch: () => Promise<CheckLaunch>): CheckContext => ({
  profile,
  soak: false,
  signal: new AbortController().signal,
  args: parseCheckArgs(['--profile', profile, '--source', 'identity']),
  launch,
  diagnostic: () => undefined,
  output: () => undefined,
});

describe('parseCheckArgs', () => {
  it('reads the profile, the source and the soak flag', () => {
    expect(parseCheckArgs(['--profile', '/tmp/p', '--source', 'identity'])).toMatchObject({
      profile: '/tmp/p',
      source: 'identity',
      soak: false,
      signIn: null,
    });
    expect(parseCheckArgs(['--source', 'gmail', '--soak', '--profile', '/tmp/p'])).toMatchObject({
      profile: '/tmp/p',
      source: 'gmail',
      soak: true,
    });
  });

  it('reads the accounts, the diagnosis, the observation, the report and the sign-in session', () => {
    expect(
      parseCheckArgs([
        '--profile',
        '/tmp/p',
        '--source',
        'gmail',
        '--accounts',
        '2',
        '--account',
        'a@example.test',
        '--account',
        'b@example.test',
        '--diagnose',
        '--report',
        '/tmp/r.json',
      ]),
    ).toMatchObject({
      accounts: 2,
      account: ['a@example.test', 'b@example.test'],
      diagnose: true,
      report: '/tmp/r.json',
    });
    expect(parseCheckArgs(['--profile', '/tmp/p', '--source', 'slack', '--observe', '30'])).toMatchObject({
      observe: 30,
    });
    expect(
      parseCheckArgs(['--profile', '/tmp/p', '--sign-in', 'google:2,microsoft:2,slack:1,whatsapp:1']).signIn,
    ).toEqual([
      { provider: 'google', count: 2 },
      { provider: 'microsoft', count: 2 },
      { provider: 'slack', count: 1 },
      { provider: 'whatsapp', count: 1 },
    ]);
  });

  it('refuses a missing profile, a missing mode, an unknown flag and options without a source kind', () => {
    for (const argv of [
      ['--source', 'identity'],
      ['--profile', '/tmp/p'],
      ['--profile'],
      ['--profile', '/tmp/p', '--source', 'gmail', '--token', 'x'],
      ['--profile', '/tmp/p', '--source', 'gmail', '--sign-in', 'google:1'],
      ['--profile', '/tmp/p', '--source', 'identity', '--diagnose'],
      ['--profile', '/tmp/p', '--sign-in', 'google:1', '--observe', '5'],
      ['--profile', '/tmp/p', '--source', 'gmail', '--accounts', '0'],
      ['--profile', '/tmp/p', '--source', 'gmail', '--accounts', '1', '--account', 'a@x.test', '--account', 'b@x.test'],
      ['--profile', '/tmp/p', '--source', 'gmail', '--observe', '5', '--diagnose'],
      ['--profile', '/tmp/p', '--sign-in', 'google:1,google:1'],
      ['--profile', '/tmp/p', '--sign-in', 'google'],
    ])
      expect(() => parseCheckArgs(argv), argv.join(' ')).toThrow(CheckRefusedError);
  });

  it('reads the apple sign-in for the 1 Apple Account of a profile, and the apple structure probe (task 12.3)', () => {
    expect(parseCheckArgs(['--profile', '/tmp/p', '--sign-in', 'apple:1']).signIn).toEqual([
      { provider: 'apple', count: 1 },
    ]);
    // The one profile holds 1 Apple Account (D2): a second tab cannot sign in a second one.
    expect(() => parseCheckArgs(['--profile', '/tmp/p', '--sign-in', 'apple:2'])).toThrow(/1 Apple Account/);
    expect(parseCheckArgs(['--profile', '/tmp/p', '--source', 'apple', '--diagnose'])).toMatchObject({
      source: 'apple',
      diagnose: true,
    });
    for (const extra of [
      ['--accounts', '2'],
      ['--account', 'a@x.test'],
      ['--observe', '5'],
      ['--write', '/tmp/w'],
    ])
      expect(() => parseCheckArgs(['--profile', '/tmp/p', '--source', 'apple', ...extra]), extra[0]).toThrow(
        CheckRefusedError,
      );
  });
});

describe('refuseRealProfile', () => {
  it('refuses a profile inside a real Brief data folder and the real browser profile', () => {
    expect(() => refuseRealProfile(join(real, 'copy'), [real])).toThrow(CheckRefusedError);
    expect(() => refuseRealProfile(join(real, 'browser-profile'), [real])).toThrow(CheckRefusedError);
    expect(() => refuseRealProfile(real, [real])).toThrow(CheckRefusedError);
  });

  it('refuses a folder that holds a real data folder, and a link into one', () => {
    expect(() => refuseRealProfile(join(home, 'Library'), [real])).toThrow(CheckRefusedError);
    const link = join(home, 'link');
    symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => refuseRealProfile(join(link, 'browser-profile'), [real])).toThrow(CheckRefusedError);
  });

  it('accepts a temporary folder', () => {
    const owned = ownedProfile();
    try {
      expect(() => refuseRealProfile(owned, [real])).not.toThrow();
      expect(() => refuseRealProfile(join(owned, 'not-yet-made'), [real])).not.toThrow();
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  });

  it('knows the real data folders of each platform', () => {
    expect(realBriefDataFolders('/Users/u', 'darwin', {})).toEqual([
      join('/Users/u', 'Library', 'Application Support', 'Brief'),
      join('/Users/u', 'Library', 'Application Support', 'Brief-Dev'),
      join('/Users/u', 'Library', 'Application Support', 'brief'),
    ]);
    expect(realBriefDataFolders('C:\\Users\\u', 'win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })).toContain(
      join('C:\\Users\\u\\AppData\\Roaming', 'Brief'),
    );
  });

  // Value: protects=the development data folder on Linux, where Electron names it after the package (`brief`) and
  // folder names tell upper from lower case; fails_when=only `Brief` and `Brief-Dev` are refused; why_new=second review
  // pass 2026-12-07; seam=none
  it('knows the development data folder that Electron names after the package on Linux', () => {
    expect(realBriefDataFolders('/home/u', 'linux', {})).toContain(join('/home/u', '.config', 'brief'));
  });
});

describe('the output schema', () => {
  it('allows numbers and booleans only', () => {
    expect(CHECK_OUTPUT.safeParse({ source: 3, signedIn: true }).success).toBe(true);
    expect(CHECK_OUTPUT.safeParse({ label: 'me@example.test' }).success).toBe(false);
    expect(CHECK_OUTPUT.safeParse({ nested: { count: 1 } }).success).toBe(false);
    expect(CHECK_OUTPUT.safeParse({ items: [1, 2] }).success).toBe(false);
    expect(CHECK_OUTPUT.safeParse({ missing: null }).success).toBe(false);
  });
});

describe('structure summaries', () => {
  it('keep key names, types and lengths, and no value', () => {
    const shape = describeValue({
      subject: 'Lunch on Friday',
      from: { email: 'dee@example.test', name: 'Dee' },
      ids: ['18c2f', '18c30'],
      count: 42,
      'dee@example.test': { unread: true },
      T0123ABCD: { name: 'Team' },
    });
    const text = JSON.stringify(shape);
    for (const key of ['subject', 'from', 'email', 'ids', 'count', 'array(2)', 'string', 'number', '<key>*2'])
      expect(text).toContain(key);
    for (const value of ['Lunch', 'dee@example.test', 'Dee', '18c2f', '42', 'T0123ABCD', 'Team'])
      expect(text).not.toContain(value);
  });

  it('stop at depth 6 and read Google answers with the script-inclusion prefix', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } };
    expect(JSON.stringify(describeValue(deep))).not.toContain('"h"');
    expect(describeBody(`)]}'\n[["wrb.fr",null]]`, 'application/json')).toEqual({
      'array(1)': ['array(2)', 'string', 'null'],
    });
    expect(describeBody('<html>hi</html>', 'text/html')).toEqual({ html: 'length(15)' });
  });

  it('mask ids and every query value that is not an operation name in a path', () => {
    expect(maskPath('/mail/u/0/?authuser=dee%40example.test&ik=abc')).toBe('/mail/u/0/?authuser=<id>&ik=<id>');
    expect(maskPath('/api/conversations.history')).toBe('/api/conversations.history');
    expect(maskPath('/client/T0123ABCD/C08XYZ12')).toBe('/client/<id>/<id>');
    expect(maskPath('/owa/service.svc?action=FindItem&app=Mail')).toBe('/owa/service.svc?action=FindItem&app=Mail');
    expect(maskPath('/owa/service.svc?action=dee%40example.test')).toBe('/owa/service.svc?action=<id>');
    expect(maskPath('/files/AAMkAGI2THVSAAA=/dee@example.test')).toBe('/files/<id>/<id>');
  });
});

describe('the WhatsApp mute and star probe', () => {
  // Value: protects=the real-page probe prints field names and counts only; fails_when=a chat id, a name or a value
  // that the page put in a field name or an icon name reaches the output.
  it('keeps safe field paths and icon names with counts, and drops every other key', () => {
    const { counts, structure } = summarizeWhatsappProbe({
      rows: 4,
      messages: 3,
      muteFields: { 'd5.chat.mute.expiration:number': 4, 'd2.15550001111@c.us:number': 1, 'd1.Dee Park:string': 1 },
      starFields: { 'd0.msg.star:boolean': 3, 'row.chat.msgs[].star:boolean': 2 },
      muteValues: {
        'd5.chat.mute.expiration:number': { zero: 1, always: 1, future: 1, past: 1, other: 0 },
        'd2.15550001111@c.us:number': { zero: 0, always: 0, future: 1, past: 0, other: 0 },
      },
      starTrue: { 'd0.msg.star': 1 },
      muteIcons: { 'data-icon=muted': 2, 'data-testid=Dee Park': 1 },
      starIcons: { 'data-icon=star-msg': 1 },
      iconAgrees: 4,
      iconDisagrees: 0,
    });
    expect(counts).toMatchObject({
      probe_chat_rows: 4,
      probe_message_rows: 3,
      probe_mute_fields: 1,
      probe_star_fields: 2,
      probe_mute_icon_rows: 2,
      probe_mute_icon_agrees: 4,
      probe_mute_icon_disagrees: 0,
      probe_muted_until: 1,
      probe_muted_always: 1,
      probe_mute_expired: 1,
      probe_not_muted: 1,
    });
    expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
    const text = JSON.stringify(structure);
    expect(text).toContain('d5.chat.mute.expiration:number');
    expect(text).toContain('data-icon=muted');
    for (const value of ['15550001111', 'Dee Park']) expect(text).not.toContain(value);
  });
});

describe('the iCloud contact group field kinds', () => {
  // Value: protects=the real-page shape check of the iCloud contact groups prints field names and counts only;
  // fails_when=a group id, name or member id reaches the output, or a missing list reads as 0 groups; why_new=iCloud
  // contact groups, 2026-12-08; seam=icloudGroupFieldKinds
  it('count the groups and each field name with its value type, and no value', () => {
    const kinds = icloudGroupFieldKinds({
      syncToken: 's',
      contacts: [{ contactId: 'C-SECRET', firstName: 'Secret' }],
      groups: [
        { groupId: 'G-SECRET', name: 'Secret family', etag: 'e', contactIds: ['C-SECRET', 'C-2'] },
        { groupId: 'G-2', name: 'Empty', 'dee@example.test': 1 },
        'not an object',
      ],
    });
    expect(kinds).toEqual({
      startup_group_list: true,
      startup_field_syncToken_string: 1,
      startup_field_contacts_array: 1,
      startup_field_groups_array: 1,
      card_field_contactId_string: 1,
      card_field_firstName_string: 1,
      startup_groups: 3,
      startup_group_members: 2,
      group_field_groupId_string: 2,
      group_field_name_string: 2,
      group_field_etag_string: 1,
      group_field_contactIds_array: 1,
      group_field_other_number: 1,
      startup_group_not_object: 1,
    });
    expect(CHECK_OUTPUT.safeParse(kinds).success).toBe(true);
    for (const value of ['SECRET', 'Secret', 'Empty', 'dee@example.test'])
      expect(JSON.stringify(kinds)).not.toContain(value);
    expect(icloudGroupFieldKinds({ syncToken: 's' })).toEqual({
      startup_group_list: false,
      startup_field_syncToken_string: 1,
    });
    expect(icloudGroupFieldKinds(null)).toEqual({ startup_group_list: false });
  });
});

describe('runCheck', () => {
  it('has the identity check and a read check for each source kind (task 12.3)', () => {
    expect(Object.keys(CHECK_SOURCES)).toEqual([
      'teams-identity',
      'identity',
      'gmail',
      'google-calendar',
      'google-contacts',
      'google-drive',
      'outlook-mail',
      'slack',
      'whatsapp',
      'apple-mail',
      'apple-contacts',
      'apple-calendar',
      'apple-notes',
      'apple',
      'apple-links',
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'reports the signed-in state of each provider as yes-or-no facts only',
    async () => {
      const pages = join(__dirname, '..', 'src', 'shared', 'node', 'browser-session', 'testing', 'pages', 'identity');
      const server = await startFixturePageServer(pages, {
        route: ({ provider, app, headers }) =>
          provider === 'apple' && app === 'setup'
            ? {
                type: 'application/json',
                headers: {
                  'access-control-allow-origin': String(headers.origin ?? ''),
                  'access-control-allow-credentials': 'true',
                },
                body: readFileSync(join(pages, 'apple', 'validate-signed-in.json')),
              }
            : provider && app && app !== 'signin'
              ? { type: 'text/html; charset=utf-8', body: readFileSync(join(pages, provider, 'signed-in.html')) }
              : undefined,
      });
      const profile = mkdtempSync(join(tmpdir(), 'brief-check-identity-'));
      try {
        const launch = async () => ({
          executablePath: testChromiumPath(),
          extraArgs: TEST_CHROMIUM_ARGS,
          origins: server.origins,
        });
        const check = identityCheck({ launch, timeoutMs: 3_000 });
        const counts = await check(contextFor(profile, launch));
        expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
        for (const provider of ['google', 'microsoft', 'slack', 'whatsapp', 'apple']) {
          expect(counts[`${provider}_signed_in`]).toBe(true);
          expect(counts[`${provider}_needs_update`]).toBe(false);
        }
        expect(JSON.stringify(counts)).not.toMatch(/@|slack:|\+1555/);
      } finally {
        await server.close();
        rmSync(profile, { recursive: true, force: true });
      }
    },
    90_000,
  );

  it('refuses the real profile with exit code 2 in every mode, before it starts a browser', async () => {
    const modes = [
      ['--source', 'identity'],
      ['--source', 'identity', '--soak'],
      ...CHECK_SOURCE_KINDS.map((kind) => ['--source', kind]),
      ['--source', 'gmail', '--accounts', '2'],
      ['--source', 'outlook-mail', '--diagnose'],
      ['--source', 'slack', '--observe', '5'],
      ['--sign-in', 'google:2,microsoft:2,slack:1,whatsapp:1'],
      ['--sign-in', 'apple:1'],
      ['--source', 'apple'],
      ['--source', 'apple', '--diagnose'],
      ['--source', 'whatsapp', '--write', recipientsFile({ whatsapp: ['+15550002222'] })],
    ];
    for (const mode of modes)
      for (const profile of [join(real, 'browser-profile'), join(real, 'copy'), home]) {
        const streams = io();
        let launched = false;
        const code = await runCheck(['--profile', profile, ...mode], {
          realDataFolders: [real],
          launch: async () => {
            launched = true;
            throw new Error('no browser in this test');
          },
          ...streams,
        });
        expect(code, mode.join(' ')).toBe(2);
        expect(launched).toBe(false);
        expect(streams.out).toEqual([]);
        expect(streams.err.join('\n')).toMatch(/refused/);
      }
  });

  it('refuses a report file inside a real Brief data folder with exit code 2', async () => {
    const owned = ownedProfile();
    try {
      const streams = io();
      expect(
        await runCheck(['--profile', owned, '--source', 'fake', '--report', join(real, 'report.json')], {
          realDataFolders: [real],
          sources: { fake: async () => ({ pages: 1 }) },
          ...streams,
        }),
      ).toBe(2);
      expect(streams.out).toEqual([]);
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  });

  it('refuses a missing profile and an unknown source with exit code 2, and prints no output', async () => {
    const owned = ownedProfile();
    try {
      for (const argv of [
        ['--source', 'fake'],
        ['--profile', owned, '--source', 'gmail'],
      ]) {
        const streams = io();
        let ran = false;
        const code = await runCheck(argv, {
          realDataFolders: [real],
          sources: { fake: async () => ((ran = true), { pages: 1 }) },
          ...streams,
        });
        expect(code).toBe(2);
        expect(ran).toBe(false);
        expect(streams.out).toEqual([]);
      }
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  });

  it('runs a check source on a temporary folder, prints its counts as JSON and writes the report', async () => {
    const owned = ownedProfile();
    try {
      const streams = io();
      let seen: unknown = null;
      const fake: CheckSource = async (context) => {
        seen = context;
        return { pages: 2, signedIn: true };
      };
      const report = join(owned, 'report.json');
      expect(
        await runCheck(['--profile', owned, '--source', 'fake', '--soak', '--report', report], {
          realDataFolders: [real],
          sources: { fake },
          ...streams,
        }),
      ).toBe(0);
      expect(seen).toMatchObject({ profile: owned, soak: true });
      expect(streams.out.map((line) => JSON.parse(line) as unknown)).toEqual([{ pages: 2, signedIn: true }]);
      expect(JSON.parse(readFileSync(report, 'utf8'))).toEqual({ pages: 2, signedIn: true });
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  });

  it('prints nothing from a check whose result holds text, and fails', async () => {
    const owned = ownedProfile();
    try {
      const streams = io();
      const leaky = (async () => ({ label: 'me@example.test' })) as unknown as CheckSource;
      expect(
        await runCheck(['--profile', owned, '--source', 'leaky'], {
          realDataFolders: [real],
          sources: { leaky },
          ...streams,
        }),
      ).toBe(1);
      expect(streams.out).toEqual([]);
      expect(streams.err.join('\n')).not.toContain('me@example.test');
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  });
});

describe('--write refusals (before any browser and any dispatch)', () => {
  const refused = async (argv: string[]) => {
    const owned = ownedProfile();
    try {
      const streams = io();
      let launched = false;
      const code = await runCheck(['--profile', owned, ...argv], {
        realDataFolders: [real],
        launch: async () => {
          launched = true;
          throw new Error('no browser in this test');
        },
        ...streams,
      });
      return { code, launched, ...streams };
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  };

  it('refuses --write without a file, with a file that cannot be read and with a file of another form', async () => {
    for (const argv of [
      ['--source', 'gmail', '--write'],
      ['--source', 'gmail', '--write', join(home, 'missing.json')],
      ['--source', 'gmail', '--write', recipientsFile({ email: ['not an address'] })],
      ['--source', 'gmail', '--write', recipientsFile({ phone: ['+15550002222'] })],
      ['--source', 'gmail', '--write', recipientsFile({ whatsapp: ['+15550002222'] })],
    ]) {
      const result = await refused(argv);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.launched).toBe(false);
      expect(result.out).toEqual([]);
    }
  });

  it('refuses a recipient that is not in the file before any dispatch, and prints no recipient', async () => {
    const file = recipientsFile({ email: ['owner@example.test'], slack: ['C1001'], whatsapp: ['+15550002222'] });
    for (const argv of [
      ['--source', 'gmail', '--write', file, '--to', 'stranger@example.test'],
      ['--source', 'outlook-mail', '--write', file, '--to', 'stranger@example.test'],
      ['--source', 'slack', '--write', file, '--to', 'C9999'],
      ['--source', 'whatsapp', '--write', file, '--to', '+15550009999'],
    ]) {
      const result = await refused(argv);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.launched).toBe(false);
      expect(result.err.join('\n')).toMatch(/not in the approved recipients file/);
      expect(result.err.join('\n')).not.toMatch(/stranger|C9999|15550009999/);
    }
  });

  it('refuses --write for a source without a write proof and with more than 1 account', async () => {
    const file = recipientsFile({ email: ['owner@example.test'] });
    for (const argv of [
      ['--source', 'google-drive', '--write', file],
      ['--source', 'identity', '--write', file],
      ['--source', 'gmail', '--write', file, '--accounts', '2'],
      ['--source', 'gmail', '--write', file, '--observe', '5'],
      ['--source', 'gmail', '--to', 'owner@example.test'],
    ]) {
      const result = await refused(argv);
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.launched).toBe(false);
    }
  });

  it('refuses a recipient again at the dispatch when it is not approved', async () => {
    const { prepareWrite } = await import('../scripts/lib/browserSessionCheck/write');
    const plan = prepareWrite('gmail', recipientsFile({ email: ['Owner@Example.test'] }), null);
    expect(plan.recipient).toBe('owner@example.test');
    expect(() => plan.approve('stranger@example.test')).toThrow(CheckRefusedError);
    expect(plan.approve('OWNER@example.test')).toBe('owner@example.test');
  });
});

/** The fixture world of fixture mode: every provider's fixture pages, with the test Chromium. */
interface FixtureWorld {
  launch: () => Promise<CheckLaunch>;
  close(): Promise<void>;
  fixture: {
    complete(provider: BrowserProvider, who: Record<string, string>, o?: { tab?: string }): void;
    outlook: { setMalformed(kind: string | null, email?: string): void };
    whatsapp: { chats: WaFixtureChat[] };
    icloud: { mail: { setMessageFault(folder: string, uid: number, fault: MailMessageFault | null): void } };
  };
}

async function startFixtureWorld(): Promise<FixtureWorld> {
  const fixtures = await createDevFixtures({}).browserFixtures();
  const fixture = (globalThis as { __briefBrowserFixture?: unknown }).__briefBrowserFixture as FixtureWorld['fixture'];
  return {
    launch: async () => ({
      executablePath: fixtures.executablePath,
      extraArgs: fixtures.extraArgs,
      origins: fixtures.origins,
      runtimeAdapter: headlessOnly,
    }),
    close: () => fixtures.close(),
    fixture,
  };
}

const FIXTURE_VALUES = [
  'fixture-user@icloud.com',
  'fixture-user@gmail.com',
  'second-user@gmail.com',
  'fixture-user@outlook.com',
  'T0001',
  'U0001',
  '15550001111',
  'Fixture',
  'owa-bearer',
  'xoxc',
];

const expectNoFixtureValue = (text: string): void => {
  for (const value of FIXTURE_VALUES) expect(text).not.toContain(value);
  expect(text).not.toMatch(/[^\s"<>]+@[^\s"<>]+\.[a-z]{2,}/i);
};

describe.skipIf(process.platform === 'win32')('the check runner on fixture pages', () => {
  let world: FixtureWorld;
  const profiles: string[] = [];
  const profile = (): string => {
    const made = ownedProfile();
    profiles.push(made);
    return made;
  };

  beforeAll(async () => {
    world = await startFixtureWorld();
    world.fixture.complete('google', { email: 'fixture-user@gmail.com', name: 'Fixture User' });
    world.fixture.complete('microsoft', { email: 'fixture-user@outlook.com', name: 'Fixture User' });
    world.fixture.complete('slack', { team: 'T0001', user: 'U0001', name: 'Fixture Team' });
    world.fixture.complete('whatsapp', { number: '15550001111' });
    world.fixture.complete('apple', { email: 'fixture-user@icloud.com', name: 'Fixture User' });
  }, 60_000);
  afterAll(async () => {
    await world?.close();
    for (const made of profiles) rmSync(made, { recursive: true, force: true });
  });

  const check = async (argv: string[]) => {
    const streams = io();
    const code = await runCheck(['--profile', profile(), ...argv], {
      realDataFolders: [real],
      launch: world.launch,
      ...streams,
    });
    return { code, ...streams };
  };

  const KEY_COUNT: Record<string, string> = {
    gmail: 'messages_listed',
    'google-calendar': 'calendars',
    'google-contacts': 'connections',
    'google-drive': 'files',
    'outlook-mail': 'conversations',
    slack: 'conversations',
    whatsapp: 'chats',
    'apple-mail': 'messages_read',
    'apple-contacts': 'cards',
    'apple-notes': 'records_note',
  };

  // Apple Calendar has no fixture pages (D10, `no-fixture.test.ts`): its client is tested in Vitest only.
  for (const kind of CHECK_SOURCE_KINDS.filter((k) => k !== 'apple-calendar'))
    it(`--source ${kind} runs its browser client and prints numbers and booleans only`, async () => {
      const { code, out, err } = await check(['--source', kind]);
      expect(code, err.join('\n')).toBe(0);
      expect(out).toHaveLength(1);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
      expect(counts.accounts_found).toBe(1);
      expect(counts.run_ok).toBe(true);
      expect(counts.failed_operations, JSON.stringify(counts)).toBeUndefined();
      expect(counts[KEY_COUNT[kind]!]).toBeGreaterThan(0);
      // The iCloud contact groups: the startup answer's group list and the client's group counts.
      if (kind === 'apple-contacts')
        expect(counts).toMatchObject({ group_fields_ok: true, startup_group_list: true, groups: 0, group_members: 0 });
      expectNoFixtureValue(out.join('\n') + err.join('\n'));
    }, 120_000);

  it('--accounts 2 checks 2 Google accounts side by side, each with its own counts', async () => {
    world.fixture.complete('google', { email: 'second-user@gmail.com', name: 'Second User' });
    const { code, out, err } = await check(['--source', 'gmail', '--accounts', '2']);
    expect(code, err.join('\n')).toBe(0);
    const counts = JSON.parse(out[0]!) as Record<string, unknown>;
    expect(counts.accounts_found).toBe(2);
    expect(counts.a0_run_ok).toBe(true);
    expect(counts.a1_run_ok).toBe(true);
    expect(counts.a0_messages_listed).toBeGreaterThan(0);
    expect(counts.a1_messages_listed).toBeGreaterThan(0);
    expectNoFixtureValue(out.join('\n'));
  }, 120_000);

  it('--source outlook-mail covers each read of the acquisition, with counts only', async () => {
    const { code, out, err } = await check(['--source', 'outlook-mail']);
    expect(code, err.join('\n')).toBe(0);
    const counts = JSON.parse(out[0]!) as Record<string, unknown>;
    for (const op of ['me', 'well_known_folders', 'folders', 'conversations', 'items', 'message', 'message_folder'])
      expect(counts[`${op}_ok`], `${op}: ${JSON.stringify(counts)}`).toBe(true);
    for (const op of ['attachments_read', 'download', 'catchup']) expect(counts[`${op}_ok`], op).toBe(true);
    expect(counts.me_matches_account).toBe(true);
    expect(counts.well_known_in_tree).toBe(counts.well_known_folders);
    expect(counts.message_matches_item).toBe(counts.messages_read);
    expect(counts.message_folder_matches).toBe(counts.messages_read);
    expect(counts.downloads).toBeGreaterThan(0);
    expect(counts.downloads_not_empty).toBe(counts.downloads);
    expect(counts.download_bytes).toBeGreaterThan(0);
    expect(counts.rest_form_ids).toBe(counts.ids_checked);
    expect(counts.catchup_point_found).toBe(true);
    expectNoFixtureValue(out.join('\n'));
  }, 120_000);

  it('--diagnose prints the key names of a broken answer and no value', async () => {
    world.fixture.outlook.setMalformed('conversations');
    try {
      const { code, out, err } = await check(['--source', 'outlook-mail', '--diagnose']);
      expect(code).toBe(0);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(counts.conversations_ok).toBe(false);
      const lines = err.filter((line) => line.startsWith('diagnose '));
      expect(lines.length).toBeGreaterThan(0);
      const diagnosis = JSON.parse(lines[0]!.slice('diagnose '.length)) as {
        operation: string;
        error: string;
        requests: Array<{ method: string; path: string; status: number; request: unknown; response: unknown }>;
      };
      expect(diagnosis.operation).toBe('conversations');
      expect(diagnosis.error).toBe('BrowserNeedsUpdateError');
      expect(diagnosis.requests.length).toBeGreaterThan(0);
      const last = diagnosis.requests.at(-1)!;
      expect(last.method).toBe('POST');
      expect(last.status).toBe(200);
      expect(last.path).toMatch(/^\/owa\/service\.svc\?action=FindConversation/);
      expect(JSON.stringify(last.request)).toContain('x-owa-urlpostdata');
      expect(JSON.stringify(last.response)).toMatch(/"Conversations":"string"/);
      expectNoFixtureValue(err.join('\n'));
    } finally {
      world.fixture.outlook.setMalformed(null);
    }
  }, 120_000);

  // Value: protects=the real-page probe of WhatsApp mutes and stars finds the forms that the client reads, and prints
  // names and counts only; fails_when=the probe misses `mute.expiration` or `msg.star`, or prints a chat id or name.
  it('--source whatsapp --diagnose counts mutes and stars and prints their field names only', async () => {
    const whatsapp = world.fixture.whatsapp as unknown as {
      chats: WaFixtureChat[];
      mute(jid: string, expiration: number): void;
      star(jid: string, id: string, starred: boolean): void;
    };
    if (!whatsapp.chats.some((c) => c.self)) whatsapp.chats.push(ownWhatsappChat(Date.now()));
    const own = whatsapp.chats.find((c) => c.self)!;
    const group = whatsapp.chats.find((c) => c.jid.endsWith('@g.us'))!;
    whatsapp.mute(group.jid, -1);
    whatsapp.star(own.jid, own.messages[0]!.id, true);
    try {
      const { code, out, err } = await check(['--source', 'whatsapp', '--diagnose']);
      expect(code, err.join('\n')).toBe(0);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(counts.probe_mute_star_ok).toBe(true);
      expect(counts.probe_muted_always).toBe(1);
      expect(counts.probe_mute_icon_rows).toBe(1);
      expect(counts.probe_mute_icon_disagrees).toBe(0);
      expect(counts.probe_starred_messages).toBe(1);
      // What the client itself read: the mute of each listed chat and the star of each read message.
      expect(counts.muted_always_chats).toBe(1);
      expect(counts.muted_until_chats).toBe(0);
      expect(counts.mute_read_chats).toBeGreaterThan(1);
      expect(counts.starred_read_messages).toBe(1);
      expect(counts.star_read_messages).toBeGreaterThanOrEqual(1);
      expect(counts.star_list_messages).toBeGreaterThan(0);
      expect(counts.star_list_chats).toBeGreaterThan(0);
      expect(counts.starred_list_messages).toBe(0);
      const line = err.find((l) => l.startsWith('structure '));
      expect(line).toBeDefined();
      expect(line).toContain('.chat.mute.expiration:number');
      expect(line).toContain('.msg.star:boolean');
      expectNoFixtureValue(out.join('\n') + err.join('\n'));
    } finally {
      whatsapp.mute(group.jid, 0);
      whatsapp.star(own.jid, own.messages[0]!.id, false);
    }
  }, 120_000);

  // Value: protects=the runner's count of messages that their thread read leaves out means what the import does with
  // them: read by UID and stored, or set aside as missing; fails_when=the runner sets such a message aside with another
  // code than the connector, or its count does not say the folder and the outcome; why_new=real-account check
  // 2026-12-09 (`thread_without_meta: 3`); seam=fixture pages
  it('--source apple-mail counts a message that its thread read leaves out as the import treats it', async () => {
    const mail = world.fixture.icloud.mail;
    mail.setMessageFault('INBOX', 1, 'not-in-thread');
    mail.setMessageFault('INBOX', 2, 'missing');
    try {
      const { code, out, err } = await check(['--source', 'apple-mail']);
      expect(code, err.join('\n')).toBe(0);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
      expect(counts, JSON.stringify(counts)).toMatchObject({
        thread_without_meta_inbox: 2,
        thread_without_meta_read_by_uid: 1,
        'set_aside_message_apple-mail-message-missing': 1,
      });
      expect(counts['set_aside_message_apple-mail-message-unreadable']).toBeUndefined();
      expectNoFixtureValue(out.join('\n'));
    } finally {
      mail.setMessageFault('INBOX', 1, null);
      mail.setMessageFault('INBOX', 2, null);
    }
  }, 120_000);

  const WRITE_CASES: Array<{ kind: string; lists: Record<string, string[]>; ops: string[] }> = [
    {
      kind: 'gmail',
      lists: { email: ['ana@example.com'] },
      ops: ['draft_create', 'draft_update', 'draft_discard', 'send', 'reply', 'star', 'unstar'],
    },
    {
      kind: 'outlook-mail',
      lists: { email: ['ana@example.com'] },
      ops: ['draft_create', 'draft_update', 'draft_discard', 'send', 'reply', 'flag', 'unflag'],
    },
    {
      kind: 'apple-mail',
      lists: { email: ['ana@example.com'] },
      ops: [
        'draft_save',
        'draft_read_back',
        'file_upload',
        'file_draft',
        'file_read_back',
        'replace',
        'discard',
        'fidelity_draft',
        'fidelity_read_back',
        'send_recipients',
        'send',
        'fidelity_sent_read',
        'reply_recipients',
        'reply',
      ],
    },
    { kind: 'slack', lists: { slack: ['D1002'] }, ops: ['post', 'thread_reply', 'reaction_add', 'reaction_remove'] },
    // WhatsApp writes only in the own "message yourself" chat: the approved number is the paired number.
    {
      kind: 'whatsapp',
      lists: { whatsapp: ['+15550001111'] },
      ops: ['text', 'reply', 'reaction_add', 'reaction_remove', 'file'],
    },
  ];
  for (const { kind, lists, ops } of WRITE_CASES)
    it(`--source ${kind} --write runs the write proof to the approved recipient, with counts only`, async () => {
      const whatsapp = world.fixture.whatsapp;
      if (kind === 'whatsapp' && !whatsapp.chats.some((c) => c.self)) whatsapp.chats.push(ownWhatsappChat(Date.now()));
      const { code, out, err } = await check(['--source', kind, '--write', recipientsFile(lists), '--diagnose']);
      expect(code, err.join('\n')).toBe(0);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
      expect(counts.recipient_approved).toBe(true);
      for (const op of ops) expect(counts[`${op}_ok`], `${op}: ${JSON.stringify(counts)} ${err.join('\n')}`).toBe(true);
      expect(counts.writes_dispatched).toBeGreaterThan(0);
      if (kind === 'whatsapp') {
        expect(counts).toMatchObject({
          read_text: true,
          read_quote: true,
          read_reaction_after_add: true,
          read_reaction_after_remove: false,
          read_file: true,
        });
        // Brief does not create WhatsApp groups (owner decision 2026-12-06): the proof has no group step.
        expect(Object.keys(counts).some((key) => key.startsWith('group'))).toBe(false);
      }
      if (kind === 'apple-mail')
        expect(counts).toMatchObject({
          file_exact: true,
          fidelity_stored_draft_ok: true,
          fidelity_sent_ok: true,
          send_outcome_confirmed: true,
          reply_outcome_confirmed: true,
          reply_in_reply_to_set: true,
          inbox_unread_not_lower: true,
        });
      expectNoFixtureValue(out.join('\n'));
    }, 180_000);

  // Value: protects=a real proof of the quoted Gmail reply (review fix 2891ed178): Gmail keeps the pasted HTML with its
  // quotation exactly, and the reply goes only to the approved recipient (since the owner decision of 2026-12-08 a
  // thread with unread mail is accepted); fails_when=the runner has no quoted reply, or sends without the exact HTML;
  // why_new=real re-run 2026-12-07 (no real quoted reply had run); seam=fixture pages
  it('--source gmail --write reply-quoted sends 1 quoted reply in the newest test thread, with counts only', async () => {
    const before = process.env.BRIEF_CHECK_WRITE_OPS;
    process.env.BRIEF_CHECK_WRITE_OPS = 'send,reply-quoted';
    try {
      const { code, out, err } = await check([
        '--source',
        'gmail',
        '--write',
        recipientsFile({ email: ['ana@example.com'] }),
        '--diagnose',
      ]);
      expect(code, err.join('\n')).toBe(0);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
      expect(counts, JSON.stringify(counts)).toMatchObject({
        send_ok: true,
        reply_quoted_ok: true,
        reply_quoted_html_exact: true,
        reply_quoted_recipients_ok: true,
        reply_quoted_confirmed_in_sent: true,
        writes_dispatched: 2,
      });
      expectNoFixtureValue(out.join('\n'));
    } finally {
      if (before === undefined) delete process.env.BRIEF_CHECK_WRITE_OPS;
      else process.env.BRIEF_CHECK_WRITE_OPS = before;
    }
  }, 180_000);

  // Value: protects=a real WhatsApp send proof of exactly 1 message: BRIEF_CHECK_WRITE_OPS=text sends the text only and
  // reads it back, with no reply, reaction or file; fails_when=the WhatsApp proof ignores the operations and sends 4
  // writes; why_new=real re-run 2026-12-07 (1 send to prove the send-proof rule of 41dee2943); seam=fixture pages
  it('--source whatsapp --write with the text operation sends 1 message and reads it back', async () => {
    const whatsapp = world.fixture.whatsapp;
    if (!whatsapp.chats.some((c) => c.self)) whatsapp.chats.push(ownWhatsappChat(Date.now()));
    const before = process.env.BRIEF_CHECK_WRITE_OPS;
    process.env.BRIEF_CHECK_WRITE_OPS = 'text';
    try {
      const { code, out, err } = await check([
        '--source',
        'whatsapp',
        '--write',
        recipientsFile({ whatsapp: ['+15550001111'] }),
        '--diagnose',
      ]);
      expect(code, err.join('\n')).toBe(0);
      const counts = JSON.parse(out[0]!) as Record<string, unknown>;
      expect(counts, JSON.stringify(counts)).toMatchObject({ text_ok: true, read_text: true, writes_dispatched: 1 });
      for (const key of ['reply_ok', 'reaction_add_ok', 'file_ok']) expect(counts[key], key).toBeUndefined();
      expectNoFixtureValue(out.join('\n'));
    } finally {
      if (before === undefined) delete process.env.BRIEF_CHECK_WRITE_OPS;
      else process.env.BRIEF_CHECK_WRITE_OPS = before;
    }
  }, 180_000);

  it('--source apple --diagnose prints the iCloud page and request structures, masked', async () => {
    world.fixture.complete('apple', { email: 'fixture-user@icloud.com', name: 'Fixture User' });
    const { code, out, err } = await check(['--source', 'apple', '--diagnose']);
    expect(code, err.join('\n')).toBe(0);
    expect(out).toHaveLength(1);
    const counts = JSON.parse(out[0]!) as Record<string, unknown>;
    expect(CHECK_OUTPUT.safeParse(counts).success).toBe(true);
    expect(counts).toMatchObject({ signed_in: true, signed_out: false, needs_update: false, on_app_origin: true });
    expect(counts.elements).toBeGreaterThan(0);
    expect(counts.frames).toBeGreaterThan(0);
    const lines = err.filter((line) => line.startsWith('diagnose '));
    const diagnoses = lines.map(
      (line) =>
        JSON.parse(line.slice('diagnose '.length)) as { source: string; operation: string } & Record<string, unknown>,
    );
    expect(diagnoses.map((d) => d.operation)).toEqual(['page', 'frames', 'requests']);
    for (const d of diagnoses) expect(d.source).toBe('apple');
    const page = diagnoses[0]! as unknown as { page: { title: unknown }; dom: { tag: string } | null };
    expect(page.dom?.tag).toBe('body');
    // The title leaves as a length and character classes only.
    expect(page.page.title).toMatchObject({ length: 6, lower: true });
    // The app's own session check, masked: its answer as a structure, with no value.
    const requests = diagnoses[2]! as unknown as {
      requests: Array<{ method: string; path: string; status: number; response: unknown }>;
    };
    const validate = requests.requests.find((r) => r.method === 'POST' && r.path.startsWith('/setup/ws/1/validate'));
    expect(validate?.status).toBe(200);
    expect(JSON.stringify(validate?.response)).toContain('"appleId":"string"');
    expectNoFixtureValue(out.join('\n') + err.join('\n'));
  }, 120_000);

  it('--observe lists the requests of the web app with structures only', async () => {
    const { code, out, err } = await check(['--source', 'gmail', '--observe', '2']);
    expect(code, err.join('\n')).toBe(0);
    expect(out).toHaveLength(2);
    const observation = JSON.parse(out[0]!) as {
      observe: { requests: Array<{ method: string; path: string; statuses: number[]; count: number }> };
    };
    expect(observation.observe.requests.length).toBeGreaterThan(0);
    expect(observation.observe.requests.some((r) => r.method === 'POST' && r.path.startsWith('/sync/'))).toBe(true);
    const counts = JSON.parse(out[1]!) as Record<string, unknown>;
    expect(counts.observed_requests).toBe(observation.observe.requests.length);
    expectNoFixtureValue(out.join('\n'));
  }, 120_000);
});

describe.skipIf(process.platform === 'win32')('the sign-in session on fixture pages', () => {
  let world: FixtureWorld;
  beforeAll(async () => {
    world = await startFixtureWorld();
  }, 60_000);
  afterAll(async () => {
    await world?.close();
  });

  it('--sign-in google:2 opens 2 tabs; a sign-in and a close of the window report 1 signed in and 1 still needed', async () => {
    const owned = ownedProfile();
    try {
      const streams = io();
      let opened = 0;
      const code = await runCheck(['--profile', owned, '--sign-in', 'google:2'], {
        realDataFolders: [real],
        launch: world.launch,
        signIn: {
          probeTimeoutMs: 2_000,
          onOpen: async ({ tabs }) => {
            opened = tabs;
            // The owner signs in to 1 account, then closes the window.
            world.fixture.complete('google', { email: 'fixture-user@gmail.com', name: 'Fixture User' });
            await quitVisibleChrome(owned);
          },
        },
        ...streams,
      });
      expect(code, streams.err.join('\n')).toBe(0);
      expect(opened).toBe(2);
      const counts = JSON.parse(streams.out[0]!) as Record<string, unknown>;
      expect(counts).toMatchObject({
        tabs: 2,
        signed_in: 1,
        new: 1,
        still_needed: 1,
        google_tabs: 2,
        google_signed_in: 1,
        google_new: 1,
        google_still_needed: 1,
        restored_pages: 0,
      });
      expectNoFixtureValue(streams.out.join('\n'));
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  }, 120_000);

  it('--sign-in apple:1 opens 1 tab on iCloud; a sign-in and a close report the Apple Account of the session check', async () => {
    const owned = ownedProfile();
    try {
      const streams = io();
      let opened = 0;
      const code = await runCheck(['--profile', owned, '--sign-in', 'apple:1'], {
        realDataFolders: [real],
        launch: world.launch,
        signIn: {
          probeTimeoutMs: 2_000,
          onOpen: async ({ tabs }) => {
            opened = tabs;
            world.fixture.complete('apple', { email: 'fixture-user@icloud.com', name: 'Fixture User' });
            await quitVisibleChrome(owned);
          },
        },
        ...streams,
      });
      expect(code, streams.err.join('\n')).toBe(0);
      expect(opened).toBe(1);
      const counts = JSON.parse(streams.out[0]!) as Record<string, unknown>;
      expect(counts).toMatchObject({
        tabs: 1,
        signed_in: 1,
        new: 1,
        still_needed: 0,
        apple_tabs: 1,
        apple_signed_in: 1,
        apple_new: 1,
        apple_still_needed: 0,
        restored_pages: 0,
      });
      expectNoFixtureValue(streams.out.join('\n'));
    } finally {
      rmSync(owned, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.skipIf(process.platform === 'win32')('the __name helper of tsx-compiled in-page functions', () => {
  // What `tsx` (esbuild keepNames) makes of an in-page function: a call of `__name`, which a page does not define.
  const TSX_COMPILED = '(() => { const read = __name(() => 7, "read"); return read(); })()';

  it('defines __name in a page that was open before the attachment, after a navigation and in a new page', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-check-keepnames-'));
    const chromium = await startTestChromium({ profileDir: dir });
    try {
      const plain = await attachBrowser(chromium.endpoint);
      const [before] = await plain.pages();
      await expect(before!.page.evaluate(TSX_COMPILED)).rejects.toThrow(/__name is not defined/);
      await plain.close();

      const browser = await withKeepNamesHelper(attachBrowser)(chromium.endpoint);
      const [open] = await browser.pages();
      expect(await open!.page.evaluate(TSX_COMPILED)).toBe(7);
      await open!.page.goto('data:text/html,<p>next</p>');
      expect(await open!.page.evaluate(TSX_COMPILED)).toBe(7);
      const made = await browser.newPage();
      await made.page.goto('data:text/html,<p>new</p>');
      expect(await made.page.evaluate(TSX_COMPILED)).toBe(7);
      expect(await (await browser.pageByTarget(made.targetId)).evaluate(TSX_COMPILED)).toBe(7);
      await browser.close();
    } finally {
      await chromium.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('keeps a __name function of the site', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-check-keepnames-'));
    const chromium = await startTestChromium({ profileDir: dir });
    try {
      const browser = await withKeepNamesHelper(attachBrowser)(chromium.endpoint);
      const made = await browser.newPage();
      await made.page.goto('data:text/html,<script>globalThis.__name = function () { return "site"; };</script>');
      expect(await made.page.evaluate('__name()')).toBe('site');
      await browser.close();
    } finally {
      await chromium.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('the script as a command', () => {
  const run = (args: string[]) =>
    spawnSync(
      join('node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx'),
      ['scripts/browser-session-check.ts', ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming') },
        shell: process.platform === 'win32',
      },
    );

  it('exits with code 2 for a missing profile and for the real browser profile in each mode', () => {
    const missing = run(['--source', 'identity']);
    expect(missing.status).toBe(2);
    expect(missing.stdout).toBe('');
    for (const mode of [
      ['--source', 'identity'],
      ['--source', 'gmail'],
      ['--sign-in', 'google:2'],
    ]) {
      const realProfile = run(['--profile', join(real, 'browser-profile'), ...mode]);
      expect(realProfile.status, mode.join(' ')).toBe(2);
      expect(realProfile.stdout).toBe('');
    }
  }, 60_000);
});

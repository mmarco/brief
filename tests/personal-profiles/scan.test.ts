/**
 * add-personal-test-profiles task 8.5 (design D13): the tracked-file check, on a temporary git repository and an owned
 * root in the temporary folder. Values are reserved example values.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claimPersonalRoot, defaultPersonalRoot } from '../../e2e/helpers/personalProfiles';
import { writeDecisionsFile, type PersonalDecisions } from '../../scripts/personal-profiles/decisions';
import { LeakNeedles } from '../../scripts/personal-profiles/leakCheck';
import {
  HOOK_MARK,
  SCAN_EXCLUSIONS,
  SCAN_NEEDLES_FILE,
  formatScanExclusions,
  installPreCommitHook,
  offerPreCommitHook,
  runScanCli,
  writeScanNeedles,
} from '../../scripts/personal-profiles/scan';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ALLOWED = 'recipient@example.com';
/** A small, fixed list of common words, so that the result does not depend on the machine's word list. */
const DICTIONARY: ReadonlySet<string> = new Set(['budget', 'ledgerbook', 'meadow']);
const SOURCE_VALUE = 'Quillamorphic Ledgerworth';

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

/** A fake home, checkout and owned root, and a git repository with one commit. */
function sandbox(): { home: string; checkout: string; root: string; repo: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-scan-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  mkdirSync(checkout);
  const root = defaultPersonalRoot(home);
  claimPersonalRoot({ root, home, checkout });
  const repo = join(base, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'tester@example.com');
  git(repo, 'config', 'user.name', 'Tester');
  git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# Example\n\nNothing personal here.\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', 'init');
  return { home, checkout, root, repo };
}

/** Writes a key file into the owned root and returns the key. */
function keyed(root: string): Buffer {
  const key = randomBytes(32);
  writeFileSync(join(root, 'key'), key, { mode: 0o600 });
  chmodSync(join(root, 'key'), 0o600);
  return key;
}

/** Writes a file into the repository and commits it. */
function commitFile(repo: string, name: string, content: string): void {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), content);
  git(repo, 'add', name);
  git(repo, 'commit', '-q', '-m', name);
}

/**
 * The records of a needle file of version 3 in the form of versions 1 and 2: each record without its last byte (the
 * kind). Window hash (4 bytes), length (1 byte), value hash (8 bytes) stay.
 */
function withoutKinds(records: string): string {
  const bytes = Buffer.from(records, 'base64');
  const out: Buffer[] = [];
  for (let at = 0; at + 14 <= bytes.length; at += 14) out.push(bytes.subarray(at, at + 13));
  return Buffer.concat(out).toString('base64');
}

function decide(root: string): void {
  const decisions: PersonalDecisions = {
    version: 1,
    sourceProfile: '/Users/example/Library/Application Support/brief',
    sampleFraction: 0.1,
    fixtureSourceKinds: ['gmail'],
    liveSendSourceKinds: ['gmail', 'slack'],
    allowlist: [
      { role: 'email', sourceKind: 'gmail', value: ALLOWED },
      { role: 'self', sourceKind: 'slack', value: 'self', providerId: 'U0SELF0101' },
    ],
    sendLimit: 5,
  };
  writeDecisionsFile(join(root, 'decisions.json'), decisions);
}

function scan(box: ReturnType<typeof sandbox>, summary = false): { code: number; text: string } {
  const lines: string[] = [];
  const code = runScanCli({
    root: box.root,
    home: box.home,
    checkout: box.checkout,
    repo: box.repo,
    summary,
    say: (l) => lines.push(l),
  });
  return { code, text: lines.join('\n') };
}

describe('the tracked-file check', () => {
  it('passes and says that it checked nothing when there is no decisions file', () => {
    const box = sandbox();
    writeFileSync(join(box.repo, 'notes.txt'), `${ALLOWED}\n`);
    git(box.repo, 'add', 'notes.txt');
    const { code, text } = scan(box);
    expect(code).toBe(0);
    expect(text).toMatch(/checked nothing/);
  });

  it('fails on a staged file with an allowlist value, names the file and the line, and never the value', () => {
    const box = sandbox();
    decide(box.root);
    writeFileSync(join(box.repo, 'notes.txt'), `first line\nsecond line\nmail ${ALLOWED.toUpperCase()} here\n`);
    git(box.repo, 'add', 'notes.txt');
    const { code, text } = scan(box);
    expect(code).toBe(1);
    expect(text).toMatch(/notes\.txt:3 \(staged\): email \(allowlist\)/);
    expect(text.toLowerCase()).not.toContain(ALLOWED);
  });

  it('finds a provider id of the allowlist in a tracked file', () => {
    const box = sandbox();
    decide(box.root);
    writeFileSync(join(box.repo, 'ids.ts'), "export const ID = 'U0SELF0101';\n");
    git(box.repo, 'add', 'ids.ts');
    git(box.repo, 'commit', '-q', '-m', 'ids');
    const { code, text } = scan(box);
    expect(code).toBe(1);
    expect(text).toMatch(/ids\.ts:1: provider-id \(allowlist\)/);
    expect(text).not.toContain('U0SELF0101');
  });

  it('finds a source value through the needle file, which holds no plain value and has mode 0600', () => {
    const box = sandbox();
    decide(box.root);
    const key = randomBytes(32);
    writeFileSync(join(box.root, 'key'), key, { mode: 0o600 });
    chmodSync(join(box.root, 'key'), 0o600);
    const needles = new LeakNeedles();
    needles.add(SOURCE_VALUE, needles.origin({ table: 'contacts', column: 'display_name', class: 'pseudonym' }));
    expect(writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY }).values).toBe(1);
    const file = join(box.root, SCAN_NEEDLES_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, 'utf8').toLowerCase()).not.toContain('quillamorphic');

    writeFileSync(join(box.repo, 'spec.ts'), `// one\n// two\nconst name = '${SOURCE_VALUE}';\n`);
    git(box.repo, 'add', 'spec.ts');
    git(box.repo, 'commit', '-q', '-m', 'spec');
    const { code, text } = scan(box);
    expect(code).toBe(1);
    expect(text).toMatch(/spec\.ts:3: person-name/);
    expect(text.toLowerCase()).not.toContain('quillamorphic');
  });

  it('files only the identity values of the source, by the class and kind of their column', () => {
    const box = sandbox();
    const key = randomBytes(32);
    const needles = new LeakNeedles();
    const at = (table: string, column: string, kind: 'pseudonym' | 'text' = 'pseudonym'): number =>
      needles.origin({ table, column, class: kind });
    const filed = [
      [SOURCE_VALUE, at('contacts', 'display_name')],
      ['Quillamorphic', at('contacts', 'display_name')],
      ['quill.ledger@example.org', at('slack_profiles', 'email')],
      ['(202) 555-0143', at('slack_profiles', 'phone')],
      ['quill.ledger', at('slack_profiles', 'handle')],
      ['quillon-example.org', at('microsoft_accounts', 'tenant_domain')],
      ['Quillon Workspace', at('slack_accounts', 'team_name')],
      ['ledger.quill@example.net', at('contact_identities', 'identity_value')],
      ['+12025550188', at('contact_identities', 'identity_value')],
    ] as const;
    const notFiled = [
      ['Avery', at('contacts', 'display_name')],
      ['555-0143', at('slack_profiles', 'phone')],
      ['gmail.com', at('microsoft_accounts', 'tenant_domain')],
      ['U0QUILL0101', at('slack_profiles', 'user_id')],
      ['budgeting', at('gmail_messages', 'title', 'text')],
      ['Quarterly budget review', at('gmail_messages', 'title', 'text')],
    ] as const;
    for (const [value, origin] of [...filed, ...notFiled]) needles.add(value, origin);
    expect(writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY }).values).toBe(filed.length);
  });

  it('finds a source value only as a whole word or a whole value', () => {
    const box = sandbox();
    decide(box.root);
    const key = randomBytes(32);
    writeFileSync(join(box.root, 'key'), key, { mode: 0o600 });
    chmodSync(join(box.root, 'key'), 0o600);
    const needles = new LeakNeedles();
    needles.add(SOURCE_VALUE, needles.origin({ table: 'contacts', column: 'display_name', class: 'pseudonym' }));
    writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY });
    writeFileSync(
      join(box.repo, 'words.txt'),
      `x${SOURCE_VALUE}
${SOURCE_VALUE}s
${SOURCE_VALUE}_1
${SOURCE_VALUE}é
(${SOURCE_VALUE}).
`,
    );
    git(box.repo, 'add', 'words.txt');
    git(box.repo, 'commit', '-q', '-m', 'words');
    const { code, text } = scan(box);
    expect(code).toBe(1);
    expect(text.match(/: person-name$/gm)).toHaveLength(1);
    expect(text).toMatch(/words\.txt:5: person-name/);
  });

  it('reads needle files of versions 1 and 2, shows kind unknown, and says that the fixture must be built again', () => {
    const box = sandbox();
    decide(box.root);
    const key = keyed(box.root);
    const needles = new LeakNeedles();
    needles.add(SOURCE_VALUE, needles.origin({ table: 'contacts', column: 'display_name', class: 'pseudonym' }));
    writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY });
    const file = join(box.root, SCAN_NEEDLES_FILE);
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { version: number; records: string };
    expect(stored.version).toBe(3);
    commitFile(box.repo, 'spec.md', `name: ${SOURCE_VALUE}\n`);
    for (const version of [1, 2]) {
      writeFileSync(file, JSON.stringify({ ...stored, version, records: withoutKinds(stored.records) }), {
        mode: 0o600,
      });
      const { code, text } = scan(box);
      expect(code).toBe(1);
      expect(text).toMatch(/spec\.md:1: unknown/);
      expect(text).toMatch(/npm run test:personal:setup/);
      expect(text).toMatch(/1 source values/);
      if (version === 1) expect(text).toMatch(/earlier rule/);
      else expect(text).toMatch(/version 2.*no kinds/);
    }
  });

  it('passes a clean repository and says what it checked', () => {
    const box = sandbox();
    decide(box.root);
    const { code, text } = scan(box);
    expect(code).toBe(0);
    expect(text).toMatch(/no find/);
    expect(text).toMatch(/2 allowlist values/);
    expect(text).toMatch(/no needle file/);
  });
});

describe('the kinds and the exclusions of the needle file', () => {
  const at = (needles: LeakNeedles, table: string, column: string, kind: 'pseudonym' | 'text' = 'pseudonym') =>
    needles.origin({ table, column, class: kind });

  it('leaves out the app and provider vocabulary, reserved and public domains and dictionary words, by reason', () => {
    const box = sandbox();
    const key = randomBytes(32);
    const needles = new LeakNeedles();
    const filed = [
      ['Quillon Workspace', at(needles, 'slack_accounts', 'team_name')],
      ['Quillamorphic', at(needles, 'contacts', 'display_name')],
      ['quill.ledger', at(needles, 'slack_profiles', 'handle')],
      ['quillon-example.org', at(needles, 'microsoft_accounts', 'tenant_domain')],
    ] as const;
    const left = [
      // The names of the source kinds and brands, and the provider constants.
      ['Google Calendar', at(needles, 'source_accounts', 'label'), 'app-vocabulary'],
      ['WhatsApp', at(needles, 'slack_accounts', 'team_name'), 'app-vocabulary'],
      ['apple-mail', at(needles, 'slack_profiles', 'handle'), 'app-vocabulary'],
      ['Slackbot', at(needles, 'contacts', 'display_name'), 'app-vocabulary'],
      // The default names of mailboxes, folders, labels and calendars.
      ['Sent Items', at(needles, 'source_accounts', 'label'), 'provider-default'],
      ['Deleted Items', at(needles, 'slack_accounts', 'team_name'), 'provider-default'],
      ['CATEGORY_PROMOTIONS', at(needles, 'source_accounts', 'label'), 'provider-default'],
      ['Siri Suggestions', at(needles, 'source_accounts', 'label'), 'provider-default'],
      ['Holidays in Narnia', at(needles, 'source_accounts', 'label'), 'provider-default'],
      // Domains that are no person's.
      ['example.com', at(needles, 'microsoft_accounts', 'tenant_domain'), 'example-domain'],
      ['mail.example.net', at(needles, 'microsoft_accounts', 'tenant_domain'), 'example-domain'],
      ['quillon.test', at(needles, 'microsoft_accounts', 'tenant_domain'), 'example-domain'],
      ['gmail.com', at(needles, 'microsoft_accounts', 'tenant_domain'), 'public-domain'],
      // One dictionary word as a label, a handle or a person name; a person name of one short word.
      ['Meadow', at(needles, 'source_accounts', 'label'), 'dictionary-word'],
      ['budget', at(needles, 'slack_profiles', 'handle'), 'dictionary-word'],
      ['Ledgerbook', at(needles, 'contacts', 'display_name'), 'dictionary-word'],
      ['Avery', at(needles, 'contacts', 'display_name'), 'short-name'],
      ['Quarterly budget review', at(needles, 'gmail_messages', 'title', 'text'), 'not-identity'],
    ] as const;
    for (const [value, origin] of [...filed, ...left]) needles.add(value, origin);
    const result = writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY });
    expect(result.values).toBe(filed.length);
    const expected: Record<string, number> = {};
    for (const [, , reason] of left) expected[reason] = (expected[reason] ?? 0) + 1;
    for (const reason of SCAN_EXCLUSIONS) expect(result.excluded[reason], reason).toBe(expected[reason] ?? 0);
    const line = formatScanExclusions(result);
    expect(line).toMatch(/4 identity values/);
    expect(line).toMatch(/5 provider-default/);
    expect(line).toMatch(/4 app-vocabulary/);
    expect(line.toLowerCase()).not.toContain('quill');
  });

  it('keeps an email address and a phone number whatever their words, and a person name of two words', () => {
    const box = sandbox();
    const key = randomBytes(32);
    const needles = new LeakNeedles();
    needles.add('gmail@example.com', at(needles, 'slack_profiles', 'email'));
    needles.add('+1 202 555 0143', at(needles, 'slack_profiles', 'phone'));
    needles.add('Meadow Budget', at(needles, 'contacts', 'display_name'));
    expect(writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY }).values).toBe(3);
  });

  it('prints each find with its kind, grouped by kind and by top folder, and a summary table', () => {
    const box = sandbox();
    decide(box.root);
    const key = keyed(box.root);
    const needles = new LeakNeedles();
    needles.add(SOURCE_VALUE, at(needles, 'contacts', 'display_name'));
    needles.add('+1 202 555 0143', at(needles, 'slack_profiles', 'phone'));
    needles.add('quill.ledger@example.org', at(needles, 'slack_profiles', 'email'));
    needles.add('Quillon Workspace', at(needles, 'slack_accounts', 'team_name'));
    writeScanNeedles(box.root, needles, key, { dictionary: DICTIONARY });
    commitFile(box.repo, 'src/a.test.ts', `const phone = '+1 202 555 0143';\nconst who = '${SOURCE_VALUE}';\n`);
    commitFile(box.repo, 'docs/b.md', `Mail quill.ledger@example.org about Quillon Workspace.\n`);
    commitFile(box.repo, 'docs/c.md', `Call +1 202 555 0143.\n`);
    const { code, text } = scan(box);
    expect(code).toBe(1);
    for (const line of [
      'src/a.test.ts:1: phone',
      'src/a.test.ts:2: person-name',
      'docs/b.md:1: email',
      'docs/b.md:1: label',
      'docs/c.md:1: phone',
    ])
      expect(text).toContain(line);
    // Grouped: the phone finds of docs/ come before those of src/, under one heading of the kind.
    expect(text.indexOf('docs/c.md:1: phone')).toBeLessThan(text.indexOf('src/a.test.ts:1: phone'));
    expect(text).toMatch(/^phone: 2 finds in 2 files$/m);
    expect(text).toMatch(/^ {2}docs\/: 1$/m);
    expect(text).toMatch(/^kind +source +allowlist +files$/m);
    expect(text).toMatch(/^phone +2 +0 +2$/m);
    expect(text).toMatch(/^total +5 +0 +3$/m);
    expect(text.toLowerCase()).not.toContain('quill');
    expect(text).not.toContain('555');

    const summary = scan(box, true);
    expect(summary.code).toBe(1);
    expect(summary.text).not.toContain('src/a.test.ts');
    expect(summary.text).toMatch(/^phone +2 +0 +2$/m);
    expect(summary.text).toMatch(/5 finds/);
  });
});

describe('the pre-commit hook', () => {
  it('appends to an existing hook, keeps its lines, and installs once', () => {
    const box = sandbox();
    const hook = join(box.repo, '.git', 'hooks', 'pre-commit');
    const existing = '#!/bin/sh\n~/.local/bin/agent-index-refresh post-commit "$@" >/dev/null 2>&1 &\n';
    writeFileSync(hook, existing, { mode: 0o755 });
    expect(installPreCommitHook(box.repo)).toBe('installed');
    expect(installPreCommitHook(box.repo)).toBe('present');
    const text = readFileSync(hook, 'utf8');
    expect(text.startsWith(existing)).toBe(true);
    expect(text.split(HOOK_MARK)).toHaveLength(2);
    expect(text).toMatch(/npm run --silent test:personal:scan/);
    expect(statSync(hook).mode & 0o111).toBe(0o111);
  });

  it('installs only on a yes, and makes a new hook when there is none', async () => {
    const box = sandbox();
    const hook = join(box.repo, '.git', 'hooks', 'pre-commit');
    const io = (answer: string) => ({ ask: () => Promise.resolve(answer), say: () => {} });
    expect(await offerPreCommitHook(io('no'), box.repo)).toBe('declined');
    expect(() => statSync(hook)).toThrow();
    expect(await offerPreCommitHook(io(''), box.repo)).toBe('declined');
    expect(await offerPreCommitHook(io('yes'), box.repo)).toBe('installed');
    expect(readFileSync(hook, 'utf8')).toMatch(/^#!\/bin\/sh\n/);
    expect(await offerPreCommitHook(io('yes'), box.repo)).toBe('present');
  });

  it('asks nothing outside a git repository', async () => {
    const box = sandbox();
    const asked: string[] = [];
    const io = { ask: (q: string) => (asked.push(q), Promise.resolve('yes')), say: () => {} };
    expect(await offerPreCommitHook(io, box.checkout)).toBe('no-repo');
    expect(asked).toEqual([]);
  });
});

describe('allowlistValues', () => {
  it('leaves out self and the fixed users of a provider, and keeps the personal values', async () => {
    const { allowlistValues } = await import('../../scripts/personal-profiles/scan');
    const values = allowlistValues([
      { value: 'self' },
      { value: 'Slackbot', providerId: 'USLACKBOT' },
      { value: 'recipient@example.com' },
      { value: '+1 202 555 0142' },
    ]);
    expect(values).toEqual(['recipient@example.com', '+1 202 555 0142', '12025550142']);
  });
});

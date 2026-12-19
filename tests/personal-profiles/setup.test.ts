/**
 * add-personal-test-profiles task 2.3: the questions and refusals of the setup routine (design D2), with scripted
 * answers. Every case uses a fake home, checkout and source profile in the temporary folder and reserved example
 * values. No case reads a real profile or the real owned root.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { open } from '../../src/db/index';
import { PERSONAL_OWNER_MARKER, defaultPersonalRoot } from '../../e2e/helpers/personalProfiles';
import { readDecisionsFile, type PersonalDecisions } from '../../scripts/personal-profiles/decisions';
import {
  DECISIONS_FILE,
  SetupRefusal,
  askUntilInputEnds,
  parseSetupArgs,
  runSetup,
  type SetupIO,
} from '../../scripts/personal-profiles/setup';

const made: string[] = [];
/** One empty Brief database made by the migrations, copied into each sandbox's source profile. */
let template = '';
beforeAll(() => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-setup-template-')));
  template = join(dir, 'brief.db');
  open(template).close();
});
afterAll(() => {
  if (template) rmSync(join(template, '..'), { recursive: true, force: true });
});
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sandbox() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-setup-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  const source = join(base, 'source-profile');
  mkdirSync(checkout, { recursive: true });
  mkdirSync(source, { recursive: true });
  copyFileSync(template, join(source, 'brief.db'));
  return { base, home, checkout, source, root: defaultPersonalRoot(home) };
}

/** Answers the questions in order and records them. Fails when a question has no answer left. */
function scripted(answers: string[]): SetupIO & { questions: string[]; lines: string[] } {
  const questions: string[] = [];
  const lines: string[] = [];
  return {
    questions,
    lines,
    ask: (question) => {
      questions.push(question);
      const answer = answers.shift();
      if (answer === undefined) return Promise.reject(Error(`No scripted answer for: ${question}`));
      return Promise.resolve(answer);
    },
    say: (line) => {
      lines.push(line);
    },
  };
}

/** An IO that fails on any question. */
function silent(): SetupIO & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    ask: (question) => Promise.reject(Error(`Unexpected question: ${question}`)),
    say: (line) => {
      lines.push(line);
    },
  };
}

function complete(source: string): PersonalDecisions {
  return {
    version: 1,
    sourceProfile: source,
    sampleFraction: 0.1,
    fixtureSourceKinds: ['gmail', 'whatsapp'],
    liveSendSourceKinds: ['gmail', 'whatsapp'],
    allowlist: [
      { role: 'email', sourceKind: 'gmail', value: 'recipient@example.com' },
      { role: 'chat-phone', sourceKind: 'whatsapp', value: '+1 202 555 0142' },
    ],
    sendLimit: 5,
  };
}

describe('personal profile setup', () => {
  it('asks every decision on the first run and writes the file with mode 0600', async () => {
    const box = sandbox();
    const io = scripted([
      box.source, // source profile
      '', // sample fraction: default 0.10
      '2026-01-01..2026-06-30', // date window
      'gmail, whatsapp', // fixture source kinds
      'gmail whatsapp', // live send source kinds
      'email gmail recipient@example.com',
      'chat-phone whatsapp +1 202 555 0142',
      '', // end of the allowlist
      '3', // send limit
    ]);
    const result = await runSetup({ ...box, dryRun: true, io });
    expect(io.questions).toHaveLength(9);
    for (const topic of [/source profile/i, /sample/i, /date window/i, /keep/i, /send from/i, /allowlist/i, /limit/i])
      expect(
        io.questions.some((q) => topic.test(q)),
        String(topic),
      ).toBe(true);
    const file = join(box.root, DECISIONS_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(box.root).mode & 0o777).toBe(0o700);
    expect(readDecisionsFile(file)).toEqual({
      version: 1,
      sourceProfile: box.source,
      sampleFraction: 0.1,
      dateWindow: { from: '2026-01-01', to: '2026-06-30' },
      fixtureSourceKinds: ['gmail', 'whatsapp'],
      liveSendSourceKinds: ['gmail', 'whatsapp'],
      allowlist: [
        { role: 'email', sourceKind: 'gmail', value: 'recipient@example.com' },
        { role: 'chat-phone', sourceKind: 'whatsapp', value: '+1 202 555 0142' },
      ],
      sendLimit: 3,
    });
    expect(result.decisions.sendLimit).toBe(3);
    // A dry run copies nothing and makes no key: the root holds the marker and the decisions only.
    expect(readdirSync(box.root).sort()).toEqual([PERSONAL_OWNER_MARKER, DECISIONS_FILE].sort());
  });

  it('asks again after an answer that is not valid', async () => {
    const box = sandbox();
    const io = scripted([
      box.source,
      '2', // not a fraction
      '0.25',
      '',
      'gmail',
      'fax', // unknown source kind
      'gmail',
      'email teams recipient@example.com', // not a live send source kind
      'email gmail recipient@example.com',
      '',
      '0', // not a positive limit
      '',
    ]);
    const result = await runSetup({ ...box, dryRun: true, io });
    expect(result.decisions.sampleFraction).toBe(0.25);
    expect(result.decisions.sendLimit).toBe(5);
    expect(result.decisions.allowlist).toEqual([
      { role: 'email', sourceKind: 'gmail', value: 'recipient@example.com' },
    ]);
    // The refusal text names the reason and never the answer.
    expect(io.lines.some((line) => /sample-fraction-invalid/.test(line))).toBe(true);
    expect(io.lines.some((line) => /source-kind-not-live/.test(line))).toBe(true);
    expect(io.lines.join('\n')).not.toContain('recipient@example.com');
  });

  it('asks no question when the decisions file is complete', async () => {
    const box = sandbox();
    await runSetup({ ...box, dryRun: true, io: scripted(completeAnswers(box.source)) });
    const io = silent();
    const result = await runSetup({ ...box, dryRun: true, io });
    expect(result.decisions).toEqual(readDecisionsFile(join(box.root, DECISIONS_FILE)));
  });

  it('asks only for the decisions that the file does not have', async () => {
    const box = sandbox();
    await runSetup({ ...box, dryRun: true, io: scripted(completeAnswers(box.source)) });
    const file = join(box.root, DECISIONS_FILE);
    const { sendLimit: _limit, allowlist: _allowlist, ...partial } = readDecisionsFile(file);
    writeFileSync(file, JSON.stringify(partial), { mode: 0o600 });
    const io = scripted(['email gmail recipient@example.com', '', '7']);
    const result = await runSetup({ ...box, dryRun: true, io });
    expect(io.questions).toHaveLength(3);
    expect(io.questions.every((q) => /allowlist|limit/i.test(q))).toBe(true);
    expect(result.decisions.sendLimit).toBe(7);
    expect(readDecisionsFile(file).sendLimit).toBe(7);
  });

  it('asks every question again with --reconfigure and keeps a value on an empty answer', async () => {
    const box = sandbox();
    const file = join(box.root, DECISIONS_FILE);
    await runSetup({ ...box, dryRun: true, io: scripted(completeAnswers(box.source)) });
    const io = scripted(['', '0.5', '', '', '', '', '']);
    const result = await runSetup({ ...box, dryRun: true, io, reconfigure: true });
    expect(io.questions).toHaveLength(7);
    expect(result.decisions).toEqual({ ...complete(box.source), sampleFraction: 0.5 });
    expect(readDecisionsFile(file)).toEqual(result.decisions);
  });

  it('stops and names the path when the source profile has no database', async () => {
    const box = sandbox();
    rmSync(join(box.source, 'brief.db'));
    await runSetup({ ...box, dryRun: true, io: scripted(completeAnswers(box.source)) }).then(
      () => expect.unreachable(),
      (error: unknown) => {
        expect(error).toBeInstanceOf(SetupRefusal);
        expect((error as Error).message).toContain(box.source);
        expect((error as Error).message).toMatch(/no Brief database/);
      },
    );
    // The routine built nothing: the root holds the marker and the decisions only.
    expect(readdirSync(box.root).sort()).toEqual([PERSONAL_OWNER_MARKER, DECISIONS_FILE].sort());
  });

  it('stops when an app runs on the fixture profile, the live profile or a run clone', async () => {
    for (const target of [join('fixture', 'frozen'), 'live', join('runs', 'run-1')]) {
      const box = sandbox();
      await runSetup({ ...box, dryRun: true, io: scripted(completeAnswers(box.source)) });
      mkdirSync(join(box.root, target), { recursive: true });
      // Chromium keeps this link, which points at no file, while an app runs on the profile.
      symlinkSync('example-host-4242', join(box.root, target, 'SingletonLock'));
      await expect(runSetup({ ...box, dryRun: true, io: silent() }), target).rejects.toThrow(/quit/i);
    }
  });

  it('refuses an owned root in a synced folder before it asks anything', async () => {
    const box = sandbox();
    const root = join(box.home, 'Library', 'CloudStorage', 'Dropbox', 'Brief-Validation', 'personal');
    await expect(runSetup({ ...box, root, dryRun: true, io: silent() })).rejects.toThrow(/synced/);
  });

  it('refuses a decisions file whose mode is not 0600', async () => {
    const box = sandbox();
    await runSetup({ ...box, dryRun: true, io: scripted(completeAnswers(box.source)) });
    const file = join(box.root, DECISIONS_FILE);
    chmodSync(file, 0o644);
    await expect(runSetup({ ...box, dryRun: true, io: silent() })).rejects.toThrow(/file-mode/);
  });

  it('offers the pre-commit hook on the first run in a git checkout, installs it on a yes, and asks nothing later', async () => {
    const box = sandbox();
    execFileSync('git', ['-C', box.checkout, 'init', '-q']);
    const hook = join(box.checkout, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho existing\n', { mode: 0o755 });
    const io = scripted([...completeAnswers(box.source), 'yes']);
    await runSetup({ ...box, dryRun: true, io });
    expect(io.questions.at(-1)).toMatch(/pre-commit hook/);
    expect(readFileSync(hook, 'utf8')).toMatch(/^#!\/bin\/sh\necho existing\n[\s\S]*test:personal:scan/);
    // A later run with a complete decisions file asks no question.
    await runSetup({ ...box, dryRun: true, io: silent() });
  });

  it('reads --reconfigure, --dry-run and --list-keep and refuses an unknown argument', () => {
    const none = {
      reconfigure: false,
      dryRun: false,
      listKeep: false,
      liveOnly: false,
      signIn: true,
      keepFailed: false,
      leakDetails: false,
    };
    expect(parseSetupArgs([])).toEqual(none);
    expect(parseSetupArgs(['--reconfigure'])).toEqual({ ...none, reconfigure: true });
    expect(parseSetupArgs(['--dry-run', '--list-keep'])).toEqual({ ...none, dryRun: true, listKeep: true });
    expect(parseSetupArgs(['--live-only', '--no-sign-in'])).toEqual({ ...none, liveOnly: true, signIn: false });
    expect(() => parseSetupArgs(['--force'])).toThrow(/--force/);
  });
});

/** The answers of a first run that give `complete(source)`. */
function completeAnswers(source: string): string[] {
  return [
    source,
    '',
    '',
    'gmail,whatsapp',
    'gmail,whatsapp',
    'email gmail recipient@example.com',
    'chat-phone whatsapp +1 202 555 0142',
    '',
    '',
  ];
}

describe('the terminal questions', () => {
  it('answers from standard input, and rejects a question that ended input cannot answer', async () => {
    const input = new PassThrough();
    const terminal = createInterface({ input, output: new PassThrough() });
    const ask = askUntilInputEnds(terminal);
    const answered = ask('First question: ');
    input.write('yes\n');
    expect(await answered).toBe('yes');
    const pending = ask('Second question: ');
    input.end();
    await expect(pending).rejects.toThrow(/standard input has ended/);
    await expect(ask('Third question: ')).rejects.toThrow(/standard input has ended/);
    terminal.close();
  });
});

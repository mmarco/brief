/**
 * add-personal-test-profiles tasks 2.1 and 2.2: the decisions file (design D2). The cases use reserved example values
 * only, and files in the temporary folder.
 */
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SAMPLE_FRACTION,
  DEFAULT_SEND_LIMIT,
  DecisionsError,
  missingDecisions,
  parseDecisions,
  readDecisionsFile,
  writeDecisionsFile,
  type PersonalDecisions,
} from '../../scripts/personal-profiles/decisions';
import { SOURCE_KINDS } from '../../src/source/kinds';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-decisions-')));
  made.push(dir);
  return dir;
}

const VALID: PersonalDecisions = {
  version: 1,
  sourceProfile: '/Users/example/Library/Application Support/Brief-Dev',
  sampleFraction: 0.1,
  dateWindow: { from: '2026-01-01', to: '2026-06-30' },
  fixtureSourceKinds: ['gmail', 'slack', 'whatsapp'],
  liveSendSourceKinds: ['gmail', 'whatsapp', 'slack'],
  allowlist: [
    { role: 'email', sourceKind: 'gmail', value: 'friend@example.com' },
    { role: 'chat-phone', sourceKind: 'whatsapp', value: '+1 202 555 0142' },
    { role: 'slack-self', sourceKind: 'slack', value: 'self', providerId: 'U0000000001' },
  ],
  sendLimit: 5,
};

/** A copy of VALID with `change` applied to a JSON clone. */
function variant(change: (value: Record<string, unknown>) => void): unknown {
  const value = JSON.parse(JSON.stringify(VALID)) as Record<string, unknown>;
  change(value);
  return value;
}
function entries(value: Record<string, unknown>): Record<string, unknown>[] {
  return value.allowlist as Record<string, unknown>[];
}
function reason(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof DecisionsError) return error.reason;
    throw error;
  }
  return undefined;
}

describe('personal test decisions', () => {
  it('parses a valid file', () => {
    expect(parseDecisions(JSON.parse(JSON.stringify(VALID)))).toEqual(VALID);
  });

  it('uses the defaults of design D2', () => {
    expect(DEFAULT_SAMPLE_FRACTION).toBe(0.1);
    expect(DEFAULT_SEND_LIMIT).toBe(5);
  });

  it('refuses an allowlist entry with no source kind', () => {
    expect(reason(() => parseDecisions(variant((v) => delete entries(v)[0]!.sourceKind)))).toBe('source-kind-missing');
  });

  it('refuses an allowlist entry with no value', () => {
    expect(reason(() => parseDecisions(variant((v) => delete entries(v)[0]!.value)))).toBe('value-missing');
    expect(reason(() => parseDecisions(variant((v) => (entries(v)[0]!.value = '  '))))).toBe('value-missing');
  });

  it('refuses an unknown source kind', () => {
    expect(reason(() => parseDecisions(variant((v) => (entries(v)[0]!.sourceKind = 'fax'))))).toBe(
      'source-kind-unknown',
    );
    expect(reason(() => parseDecisions(variant((v) => (v.fixtureSourceKinds = ['gmail', 'fax']))))).toBe(
      'source-kind-unknown',
    );
    expect(reason(() => parseDecisions(variant((v) => (v.liveSendSourceKinds = ['fax']))))).toBe('source-kind-unknown');
  });

  it('refuses an empty allowlist', () => {
    expect(reason(() => parseDecisions(variant((v) => (v.allowlist = []))))).toBe('allowlist-empty');
  });

  it('refuses a send limit that is not a positive whole number', () => {
    for (const limit of [0, -1, 1.5, '5'])
      expect(
        reason(() => parseDecisions(variant((v) => (v.sendLimit = limit)))),
        String(limit),
      ).toBe('send-limit-invalid');
  });

  it('refuses the other malformed fields with named reasons', () => {
    expect(reason(() => parseDecisions(variant((v) => (v.sampleFraction = 0))))).toBe('sample-fraction-invalid');
    expect(reason(() => parseDecisions(variant((v) => (v.sampleFraction = 1.5))))).toBe('sample-fraction-invalid');
    expect(reason(() => parseDecisions(variant((v) => (v.sourceProfile = 'relative/path'))))).toBe(
      'source-profile-invalid',
    );
    expect(
      reason(() => parseDecisions(variant((v) => (v.dateWindow = { from: '2026-07-01', to: '2026-01-01' })))),
    ).toBe('date-window-invalid');
    expect(reason(() => parseDecisions(variant((v) => (entries(v)[1]!.role = 'email'))))).toBe('role-duplicate');
    expect(reason(() => parseDecisions(variant((v) => (entries(v)[0]!.role = ''))))).toBe('role-missing');
    expect(reason(() => parseDecisions(variant((v) => (entries(v)[0]!.sourceKind = 'teams'))))).toBe(
      'source-kind-not-live',
    );
    expect(reason(() => parseDecisions(variant((v) => (v.version = 2))))).toBe('version-unknown');
    expect(reason(() => parseDecisions([]))).toBe('malformed');
  });

  it('accepts every source kind of the registry', () => {
    const all = variant((v) => {
      v.fixtureSourceKinds = [...SOURCE_KINDS];
      v.liveSendSourceKinds = [...SOURCE_KINDS];
    });
    expect(parseDecisions(all).fixtureSourceKinds).toEqual([...SOURCE_KINDS]);
  });

  it('never puts a value in the refusal message', () => {
    try {
      parseDecisions(variant((v) => (entries(v)[0]!.sourceKind = 'friend@example.com')));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(DecisionsError);
      expect((error as Error).message).not.toContain('friend@example.com');
    }
  });

  it('lists the missing fields of a partial file and refuses a complete parse of it', () => {
    const partial = { version: 1, sourceProfile: VALID.sourceProfile, sampleFraction: 0.2 };
    expect(missingDecisions(parseDecisions(partial, { partial: true }))).toEqual([
      'fixtureSourceKinds',
      'liveSendSourceKinds',
      'allowlist',
      'sendLimit',
    ]);
    expect(reason(() => parseDecisions(partial))).toBe('field-missing');
    expect(missingDecisions(VALID)).toEqual([]);
    // A field that is present must still be valid in a partial file.
    expect(reason(() => parseDecisions({ ...partial, allowlist: [] }, { partial: true }))).toBe('allowlist-empty');
  });
});

describe('the decisions file', () => {
  it('writes the file with mode 0600 and reads it back', () => {
    const file = join(tempDir(), 'decisions.json');
    writeDecisionsFile(file, VALID);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readDecisionsFile(file)).toEqual(VALID);
  });

  it('refuses a file whose mode is not 0600', () => {
    const file = join(tempDir(), 'decisions.json');
    writeDecisionsFile(file, VALID);
    for (const mode of [0o644, 0o640, 0o700, 0o400]) {
      chmodSync(file, mode);
      expect(
        reason(() => readDecisionsFile(file)),
        mode.toString(8),
      ).toBe('file-mode');
    }
  });

  it('refuses a file that is not JSON with a named reason', () => {
    const file = join(tempDir(), 'decisions.json');
    writeFileSync(file, '{', { mode: 0o600 });
    expect(reason(() => readDecisionsFile(file))).toBe('malformed');
  });

  it('refuses to write decisions that do not parse', () => {
    const file = join(tempDir(), 'decisions.json');
    expect(reason(() => writeDecisionsFile(file, { ...VALID, sendLimit: 0 }))).toBe('send-limit-invalid');
  });
});

describe('the example decisions file', () => {
  const example = JSON.parse(
    readFileSync(join(import.meta.dirname, '../../scripts/personal-profiles/decisions.example.json'), 'utf8'),
  ) as unknown;

  it('is a complete, valid decisions file', () => {
    expect(missingDecisions(parseDecisions(example))).toEqual([]);
  });

  it('holds only reserved example values', () => {
    const address = /^[a-z0-9.+-]+@example\.(?:com|org|net)$/;
    const phone = /^\+1 \d{3} 555 01\d{2}$/;
    const decisions = parseDecisions(example);
    for (const entry of decisions.allowlist) {
      expect(entry.value === 'self' || address.test(entry.value) || phone.test(entry.value), entry.role).toBe(true);
      if (entry.providerId !== undefined) expect(entry.providerId, entry.role).toMatch(/^EXAMPLE-/);
    }
    expect(decisions.sourceProfile.startsWith('/Users/example/')).toBe(true);
    // Every other string is a role name, a source kind or a date: nothing else can hold a personal value.
    const strings: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') Object.values(value).forEach(walk);
    };
    walk(example);
    const allowed = new Set<string>([
      decisions.sourceProfile,
      ...decisions.allowlist.flatMap((e) => [e.value, e.role, ...(e.providerId ? [e.providerId] : [])]),
      ...SOURCE_KINDS,
    ]);
    for (const value of strings) expect(allowed.has(value) || /^\d{4}-\d{2}-\d{2}$/.test(value), value).toBe(true);
    for (const entry of decisions.allowlist) expect(entry.role, entry.role).toMatch(/^[a-z][a-z0-9-]*$/);
  });
});

import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const { requiredChecks, validateParityEvidence } = require('./fixtures/windows-parity-evidence.cjs');
function report() {
  return {
    schemaVersion: 1,
    commit: 'a'.repeat(40),
    platform: 'win32',
    arch: 'arm64',
    checks: requiredChecks().map((c: { id: string; target: string; authorization: string }) => ({
      ...c,
      status: 'passed',
      mode: 'real',
      profile: 'owned',
      authorization: c.authorization,
      evidence: { file: 'sanitized.json', sha256: 'b'.repeat(64) },
    })),
  };
}
describe('Windows parity evidence completeness (synthetic validator tests only)', () => {
  it('requires all eight non-Apple sources on development and installed builds', () => {
    const checks = requiredChecks();
    for (const source of [
      'gmail',
      'google-calendar',
      'google-contacts',
      'google-drive',
      'outlook-mail',
      'slack',
      'whatsapp',
      'obsidian',
    ])
      for (const target of ['development', 'installed'])
        expect(
          checks.some((c: { id: string; target: string }) => c.id.startsWith(source + '.') && c.target === target),
        ).toBe(true);
    expect(validateParityEvidence(report(), 'a'.repeat(40))).toEqual([]);
  });
  it.each(['blocked', 'not-run', 'skipped'])('refuses %s instead of counting it as success', (status) => {
    const r = report();
    r.checks[0].status = status;
    expect(validateParityEvidence(r, r.commit)).toContainEqual(expect.stringContaining('status'));
  });
  it.each([
    'whatsapp.link',
    'gmail.send',
    'ask.llamacpp.answer',
    'search.vector-query',
    'embeddings.model-setup',
    'media.pdf',
  ])('fails when %s has no evidence', (id) => {
    const r = report();
    r.checks = r.checks.filter((c: { id: string }) => c.id !== id);
    expect(validateParityEvidence(r, r.commit)).toContainEqual(expect.stringContaining(id));
  });
  it('refuses fixture substitution, unapproved writes, wrong target and stale commits', () => {
    const r = report();
    r.checks[0].mode = 'fixture';
    r.checks.find((c: { id: string }) => c.id === 'gmail.send').authorization = 'read-only';
    r.checks[1].target = 'mac';
    expect(validateParityEvidence(r, 'c'.repeat(40)).length).toBeGreaterThanOrEqual(4);
  });
  it('refuses duplicates, unknown checks and absent artifact hashes', () => {
    const r = report();
    r.checks.push(r.checks[0]);
    r.checks[1].id = 'unknown';
    r.checks[2].evidence.sha256 = '';
    expect(validateParityEvidence(r, r.commit).length).toBeGreaterThanOrEqual(3);
  });
});

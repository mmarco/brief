/**
 * Aggregate evidence verification only. Live source/model specs collect evidence
 * after their existing opt-ins and exact recipient approvals. Enabling this gate
 * does not authorize those actions and never launches them.
 */
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { validateParityEvidence } = require('../tests/fixtures/windows-parity-evidence.cjs');

test('all required real Windows ARM64 development and installed checks have current evidence', () => {
  test.skip(
    process.env.BRIEF_WINDOWS_PARITY_QA !== '1',
    'Opt-in aggregate gate; live participation is separately authorized',
  );
  expect(process.platform).toBe('win32');
  expect(process.arch).toBe('arm64');
  const input = process.env.BRIEF_WINDOWS_PARITY_EVIDENCE;
  expect(input, 'provide the sanitized evidence manifest').toBeTruthy();
  const manifest = realpathSync(resolve(input!));
  expect(statSync(manifest).size).toBeLessThan(2 * 1024 * 1024);
  const report = JSON.parse(readFileSync(manifest, 'utf8'));
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  expect(
    validateParityEvidence(report, commit),
    'blocked/not-run/fixture/stale results cannot establish parity',
  ).toEqual([]);
  const root = dirname(manifest);
  for (const row of report.checks) {
    expect(isAbsolute(row.evidence.file), 'artifact references must be relative to the manifest').toBe(false);
    const path = realpathSync(resolve(root, row.evidence.file));
    const rel = relative(root, path);
    expect(
      rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel),
      'artifact escaped evidence root',
    ).toBeTruthy();
    expect(statSync(path).isFile()).toBe(true);
    expect(statSync(path).size).toBeLessThan(8 * 1024 * 1024);
    expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(row.evidence.sha256);
  }
});

import { execFileSync } from 'node:child_process';
import { expectPrivateFile } from '../../../tests/fixtures/private-file';
import { describe, expect, it } from 'vitest';
import { chmodSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  assertOwnedResource,
  createRun,
  OWNER_LABEL,
  removeRunDirectory,
  resourceName,
  saveRun,
  verifyRun,
} from './run';
import { sanitizedStage, verdict, type StageResult } from './report';

describe('mail validation isolation', () => {
  it('allocates private directories and refuses real-profile roots', () => {
    const run = createRun('a'.repeat(40));
    try {
      if (process.platform === 'win32') {
        expectPrivateFile(run.root);
        expectPrivateFile(join(run.root, 'manifest.json'));
      } else {
        expect(lstatSync(run.root).mode & 0o777).toBe(0o700);
        expect(lstatSync(join(run.root, 'manifest.json')).mode & 0o777).toBe(0o600);
      }
      expect(() => verifyRun({ ...run, root: join(homedir(), 'Library/Application Support/brief') })).toThrow();
      expect(() => verifyRun({ ...run, id: 'b'.repeat(36) })).toThrow('manifest-mismatch');
      if (process.platform === 'win32') {
        const icacls = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
        execFileSync(icacls, [run.root, '/grant', '*S-1-1-0:(R)', '/q'], { windowsHide: true });
        try {
          expect(() => verifyRun(run)).toThrow('unsafe-run-root');
        } finally {
          execFileSync(icacls, [run.root, '/remove:g', '*S-1-1-0', '/q'], { windowsHide: true });
        }
      } else {
        chmodSync(run.root, 0o755);
        expect(() => verifyRun(run)).toThrow('unsafe-run-root');
        chmodSync(run.root, 0o700);
      }
    } finally {
      removeRunDirectory(run);
    }
  });
  it('requires both manifest membership and actual resource labels for cleanup', () => {
    const run = createRun('a'.repeat(40));
    const name = resourceName(run, 'server');
    try {
      expect(() => assertOwnedResource(run, 'container', name, { [OWNER_LABEL]: run.id })).toThrow();
      run.resources.push({ kind: 'container', name });
      saveRun(run);
      expect(() => assertOwnedResource(run, 'container', name, {})).toThrow('unowned-resource');
      expect(() => assertOwnedResource(run, 'container', name, { [OWNER_LABEL]: run.id })).not.toThrow();
      expect(() => removeRunDirectory(run)).toThrow('resources-remain');
    } finally {
      run.resources = [];
      saveRun(run);
      removeRunDirectory(run);
    }
  });
});

const stage: StageResult = {
  lane: 'nextcloud',
  stage: 'interface',
  status: 'pass',
  executed: true,
  observations: 1,
  reason: 'none',
};
it('does not serialize real content, secrets, paths or arbitrary errors', () => {
  expect(
    sanitizedStage({
      ...stage,
      body: 'private',
      token: 'secret',
      address: 'person@example.com',
      path: '/Users/private',
    } as StageResult),
  ).toEqual(stage);
  expect(() => sanitizedStage({ ...stage, reason: 'token=secret' } as unknown as StageResult)).toThrow();
});
it('cannot turn an unexecuted stage or a harness fault into candidate acceptance/rejection', () => {
  expect(() => sanitizedStage({ ...stage, executed: false })).toThrow('missing-evidence');
  expect(() => sanitizedStage({ ...stage, observations: 0 })).toThrow('missing-evidence');
  expect(verdict([stage])).toBe('inconclusive');
  expect(verdict([{ ...stage, status: 'fail', reason: 'harness-fault' }])).toBe('inconclusive');
  expect(verdict([{ ...stage, status: 'unsupported', reason: 'upstream-required' }])).toBe('reject');
});

it('keeps the final report value-free and rejects malformed measurements', async () => {
  const { sanitizedReport } = await import('./report');
  const input = {
    schema: 1 as const,
    runId: 'a'.repeat(36),
    baseline: 'b'.repeat(40),
    corpus: 'mail-comparison-v1' as const,
    dependencies: { nextcloud: '35.0.0', mail: '5.10.14', node: '26.8.2', token: 'secret' },
    environment: { platform: 'darwin' as const, architecture: 'arm64' as const, path: '/private/source' },
    stages: [stage],
    measurements: [{ lane: 'brief-gmail' as const, metric: 'import-ms' as const, samples: [1, 2, 3], body: 'private' }],
    subject: 'private',
  };
  const serialized = JSON.stringify(sanitizedReport(input));
  expect(serialized).not.toMatch(/secret|private|subject/);
  expect(() =>
    sanitizedReport({ ...input, measurements: [{ lane: 'brief-gmail', metric: 'import-ms', samples: [NaN] }] }),
  ).toThrow('invalid-measurement');
});

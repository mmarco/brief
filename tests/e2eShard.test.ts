import { expect, it, vi } from 'vitest';
import { dirname, join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { main, planShard, prepareShardOutput } from '../scripts/run-e2e-shard.mjs';

it('keeps each independent-runner shard serial and fixture-only', () => {
  const inventory = ['e2e/slow.spec.ts', 'e2e/fast.spec.ts'];
  const plan = planShard(['--shard=1/2', '--run-id=candidate-1'], '/workspace', inventory, {
    'e2e/slow.spec.ts': 9,
    'e2e/fast.spec.ts': 1,
  });
  expect(plan.args).toEqual(['test', '--project=gate', '--workers=1', '--reporter=blob', 'e2e/slow\\.spec\\.ts$']);
  expect(plan.output).toBe(resolve('/workspace', '.gstack/qa-reports/e2e-shards/candidate-1/shard-1-of-2.zip'));
  const other = planShard(['--shard=2/2', '--run-id=candidate-1'], '/workspace', inventory, {
    'e2e/slow.spec.ts': 9,
    'e2e/fast.spec.ts': 1,
  });
  expect(other.args).toEqual(['test', '--project=gate', '--workers=1', '--reporter=blob', 'e2e/fast\\.spec\\.ts$']);
  expect(other.output).not.toBe(plan.output);
  expect(other.shardPlan.hash).toBe(plan.shardPlan.hash);
});

it('refuses malformed shards, unsafe report paths and unknown concurrency overrides', () => {
  for (const args of [
    [],
    ['--shard=0/2', '--run-id=x'],
    ['--shard=3/2', '--run-id=x'],
    ['--shard=1/0', '--run-id=x'],
    ['--shard=1/2', '--run-id=../outside'],
    ['--shard=1/2', '--shard=2/2', '--run-id=x'],
    ['--shard=1/2', '--run-id=x', '--run-id=y'],
    ['--shard=1/2', '--run-id=x', '--workers=4'],
  ]) {
    expect(() => planShard(args, '/workspace', ['e2e/one.spec.ts'])).toThrow();
  }
  const inventory = ['e2e/one.spec.ts', 'e2e/two.spec.ts'];
  expect(() => planShard(['--shard=1/2', '--shard=2/2', '--run-id=x'], '/workspace', inventory)).toThrow(/duplicate/i);
  expect(() => planShard(['--shard=1/2', '--run-id=x', '--run-id=y'], '/workspace', inventory)).toThrow(/duplicate/i);
});

it('refuses private snapshot runs before creating a repository blob report', () => {
  vi.stubEnv('BRIEF_MANUSCRIPT_PROFILE', '/owned/private-snapshot');
  try {
    expect(() => main(['--shard=0/2', '--run-id=privacy-check'])).toThrow(/private snapshot/);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('creates a fresh report directory and refuses reuse without touching old shards', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-shard-report-'));
  try {
    const first = planShard(['--shard=1/2', '--run-id=candidate'], root, ['e2e/a.spec.ts', 'e2e/b.spec.ts']);
    prepareShardOutput(first);
    const oldReport = join(dirname(first.output), 'shard-2-of-2.zip');
    writeFileSync(oldReport, 'old candidate');
    const next = planShard(['--shard=2/2', '--run-id=candidate'], root, ['e2e/a.spec.ts', 'e2e/b.spec.ts']);
    expect(() => prepareShardOutput(next)).toThrow(/exist|fresh/i);
    expect(readFileSync(oldReport, 'utf8')).toBe('old candidate');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

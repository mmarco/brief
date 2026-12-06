import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { main } from '../scripts/merge-e2e-shards.mjs';
import { buildShardPlan } from '../scripts/e2e-shard-plan.mjs';

const PACKAGE = resolve('node_modules/@playwright/test');
const CLI = resolve('node_modules/playwright/cli.js');

function reportFixture(subset: boolean, run: (root: string, shard: string) => void): void {
  const owner = mkdtempSync(join(tmpdir(), 'brief-shard-report-'));
  const collector = mkdtempSync(join(tmpdir(), 'brief-shard-collector-'));
  const previous = process.cwd();
  try {
    mkdirSync(join(owner, 'e2e'));
    writeFileSync(join(owner, '.gitignore'), '.gstack/\n');
    writeFileSync(
      join(owner, 'playwright.config.cjs'),
      "module.exports={testDir:'./e2e',outputDir:'.gstack/output',projects:[{name:'gate'}]};",
    );
    writeFileSync(
      join(owner, 'e2e', 'sample.spec.ts'),
      `const {test,expect}=require(${JSON.stringify(PACKAGE)});\ntest('first',()=>expect(1).toBe(1));\ntest('second',()=>expect(2).toBe(2));\ntest.skip('platform gated',()=>{});`,
    );
    const git = (args: string[]): string => execFileSync('git', args, { cwd: owner, encoding: 'utf8' });
    git(['init', '--quiet']);
    git(['-c', 'core.autocrlf=false', 'add', '.']);
    git([
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'core.hooksPath=absent-hooks',
      'commit',
      '--quiet',
      '-m',
      'owned fixture',
    ]);
    const revision = git(['rev-parse', 'HEAD']).trim();
    const shard = join(owner, '.gstack', 'shard');
    mkdirSync(shard, { recursive: true });
    const output = join(shard, 'shard-1-of-1.zip');
    execFileSync(
      process.execPath,
      [CLI, 'test', '--project=gate', '--reporter=blob', ...(subset ? ['--grep=first'] : [])],
      {
        cwd: owner,
        stdio: 'pipe',
        env: { ...process.env, PLAYWRIGHT_BLOB_OUTPUT_FILE: output },
      },
    );
    const bytes = readFileSync(output);
    writeFileSync(
      join(shard, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        runId: 'report-proof',
        revision,
        environment: { platform: process.platform, arch: process.arch, node: process.version, playwright: 'installed' },
        plan: buildShardPlan(['e2e/sample.spec.ts'], 1),
        shard: { index: 1, count: 1, files: ['e2e/sample.spec.ts'] },
        outcome: { status: 'passed', exitCode: 0 },
        blob: {
          file: 'shard-1-of-1.zip',
          size: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        },
      }),
    );
    git(['clone', '--quiet', '--no-local', owner, collector]);
    process.chdir(collector);
    run(collector, shard);
  } finally {
    process.chdir(previous);
    rmSync(owner, { recursive: true, force: true });
    rmSync(collector, { recursive: true, force: true });
  }
}

it('rejects a successful real Playwright blob that omitted a case from a planned file', () => {
  reportFixture(true, (root, shard) => {
    expect(() => main(['--run-id=report-proof', shard])).toThrow(/case|coverage|inventory/i);
    expect(existsSync(join(root, '.gstack/qa-reports/e2e-shards/report-proof/merged'))).toBe(false);
  });
}, 30_000);

it('merges a complete real Playwright blob after checking every gate case', () => {
  reportFixture(false, (root, shard) => {
    expect(main(['--run-id=report-proof', shard])).toBe(0);
    expect(existsSync(join(root, '.gstack/qa-reports/e2e-shards/report-proof/merged/report/index.html'))).toBe(true);
  });
}, 30_000);

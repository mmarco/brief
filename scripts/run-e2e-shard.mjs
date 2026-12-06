import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildShardPlan, filesFromPlaywrightList } from './e2e-shard-plan.mjs';

const cli = fileURLToPath(new URL('../node_modules/playwright/cli.js', import.meta.url));

/** @param {string} root */
export function committedRevision(root) {
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (revision.status !== 0 || !/^[0-9a-f]{40}$/.test(revision.stdout.trim()))
    throw Error('A committed candidate is required');
  const status = spawnSync(
    'git',
    [
      'status',
      '--porcelain',
      '-z',
      '--untracked-files=all',
      '--',
      '.',
      ':(exclude).gstack',
      ':(exclude).superpowers',
      ':(exclude).repowise',
    ],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
  if (status.status !== 0 || status.stdout.length)
    throw Error('Distributed shards require a clean committed candidate; commit source and test changes first');
  return revision.stdout.trim();
}

/** @param {string} root */
export function listGateInventory(root) {
  const result = spawnSync(process.execPath, [cli, 'test', '--list', '--project=gate', '--reporter=json'], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw Error(`Playwright gate listing failed: ${result.stderr || result.stdout.slice(-2000)}`);
  return JSON.parse(result.stdout);
}

export function listGateFiles(root) {
  return filesFromPlaywrightList(listGateInventory(root));
}

/** @param {string[]} args @param {string} root @param {string[]} inventory @param {Record<string, number>} weights */
export function planShard(args, root, inventory, weights = {}) {
  let shard, runId;
  for (const arg of args) {
    if (arg.startsWith('--shard=')) {
      if (shard !== undefined) throw Error('Duplicate --shard');
      shard = arg.slice(8);
    } else if (arg.startsWith('--run-id=')) {
      if (runId !== undefined) throw Error('Duplicate --run-id');
      runId = arg.slice(9);
    } else throw Error(`Unknown argument: ${arg}`);
  }
  const match = /^(\d+)\/(\d+)$/.exec(shard ?? '');
  const index = Number(match?.[1]),
    count = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(index) || !Number.isSafeInteger(count) || index < 1 || index > count)
    throw Error('Provide --shard=index/count with 1 <= index <= count');
  if (!runId || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(runId))
    throw Error('Provide a shared --run-id containing letters, digits, underscores or hyphens');
  if (count > inventory.length) throw Error('Shard count exceeds gate file count');
  const shardPlan = buildShardPlan(inventory, count, weights);
  return {
    args: [
      'test',
      '--project=gate',
      '--workers=1',
      '--reporter=blob',
      ...shardPlan.assignments[index - 1].map((file) => `${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    ],
    output: resolve(root, '.gstack/qa-reports/e2e-shards', runId, `shard-${index}-of-${count}.zip`),
    runId,
    index,
    count,
    shardPlan,
  };
}

/** @param {{output: string}} plan */
export function prepareShardOutput(plan) {
  const directory = dirname(plan.output);
  mkdirSync(dirname(directory), { recursive: true });
  // One shard per isolated runner. Reuse could pair a fresh ZIP with an old complementary shard.
  mkdirSync(directory);
}

export function main(args = process.argv.slice(2)) {
  if (process.env.BRIEF_MANUSCRIPT_PROFILE) {
    throw Error('Shards are fixture-only; private snapshot evidence must use the ordinary private report path');
  }
  const root = process.cwd();
  const revision = committedRevision(root);
  const inventory = listGateFiles(root);
  const timingsPath = join(root, 'e2e', 'file-durations.json');
  const weights = JSON.parse(readFileSync(timingsPath, 'utf8'));
  const plan = planShard(args, root, inventory, weights);
  prepareShardOutput(plan);
  // Invoke Node directly, avoiding .cmd shell quoting and preserving the pinned installed Playwright.
  const result = spawnSync(process.execPath, [cli, ...plan.args], {
    stdio: 'inherit',
    env: { ...process.env, PLAYWRIGHT_BLOB_OUTPUT_FILE: plan.output },
    windowsHide: true,
  });
  const exitCode = result.status ?? 1;
  let blob = null;
  try {
    const bytes = readFileSync(plan.output);
    blob = {
      file: `shard-${plan.index}-of-${plan.count}.zip`,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  } catch {
    /* Failed runs may not produce a blob; keep their manifest. */
  }
  const environment = {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    playwright: JSON.parse(readFileSync(join(root, 'node_modules/playwright/package.json'), 'utf8')).version,
  };
  const passed = exitCode === 0 && blob !== null && !result.error;
  writeFileSync(
    join(dirname(plan.output), 'manifest.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        runId: plan.runId,
        revision,
        environment,
        plan: plan.shardPlan,
        shard: { index: plan.index, count: plan.count, files: plan.shardPlan.assignments[plan.index - 1] },
        outcome: { status: passed ? 'passed' : 'failed', exitCode },
        blob,
      },
      null,
      2,
    ),
  );
  if (result.error) throw result.error;
  return passed ? 0 : exitCode || 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

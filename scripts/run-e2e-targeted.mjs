import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { ISOLATED_DELIVERY_SPEC, LIVE_SPEC, PERSONAL_SPEC, REAL_SPEC, REFERENCE_SPEC } from './e2e-execution.mjs';

function spawn(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, ...options });
  if (result.error) throw result.error;
  return result;
}

/** @param {{full: boolean, specs: string[]}} selection @param {number} workers */
export function planTargetedRuns(selection, workers = 2) {
  if (![1, 2].includes(workers)) throw Error('Delivery workers must be one or two');
  if (!Array.isArray(selection.specs) || !selection.specs.length) throw Error('Empty Electron selection');
  const files = [...new Set(selection.specs.map((file) => file.replaceAll('\\', '/')))].sort();
  if (files.some((file) => !/^e2e\/[\w/-]+\.spec\.ts$/.test(file))) throw Error('Invalid selected spec path');
  if (files.some((file) => REAL_SPEC.test(file))) throw Error('Real acceptance runs separately from branch iteration');
  if (files.some((file) => REFERENCE_SPEC.test(file)))
    throw Error('Reference captures run only with BRIEF_REFERENCE_CAPTURE=1 and --project=references');
  if (files.some((file) => PERSONAL_SPEC.test(file)))
    throw Error('Personal specs run only with BRIEF_PERSONAL_TESTS=1 and --project=personal');
  if (files.some((file) => LIVE_SPEC.test(file)))
    throw Error('Live specs run only with BRIEF_LIVE_TESTS=1 and --project=live');
  return [
    { project: 'isolated-delivery', files: files.filter((file) => ISOLATED_DELIVERY_SPEC.test(file)), workers },
    { project: 'gate', files: files.filter((file) => !ISOLATED_DELIVERY_SPEC.test(file)), workers: 1 },
  ]
    .filter((lane) => lane.files.length)
    .map((lane) => [
      'test',
      '--config=playwright.parallel.config.ts',
      `--project=${lane.project}`,
      '--no-deps',
      `--workers=${lane.workers}`,
      '--reporter=list',
      ...lane.files.map((file) => `${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
    ]);
}

/** @param {string[]} args */
function options(args) {
  const parsed = { base: process.env.BASE || 'origin/main', workers: 2, build: true, explain: false, specs: [] };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--no-build') parsed.build = false;
    else if (arg === '--explain') parsed.explain = true;
    else if (arg === '--base') parsed.base = args[++index] ?? '';
    else if (arg.startsWith('--base=')) parsed.base = arg.slice(7);
    else if (arg === '--workers') parsed.workers = Number(args[++index]);
    else if (arg.startsWith('--workers=')) parsed.workers = Number(arg.slice(10));
    else if (arg === '--spec') parsed.specs.push(args[++index] ?? '');
    else if (arg.startsWith('--spec=')) parsed.specs.push(arg.slice(7));
    else throw Error(`Unknown argument: ${arg}`);
  }
  if (!parsed.base || parsed.base.startsWith('-')) throw Error('--base requires a ref');
  if (![1, 2].includes(parsed.workers)) throw Error('Delivery workers must be one or two');
  return parsed;
}

/** @param {string[]} args @param {typeof spawn} run */
export function runTargeted(args = process.argv.slice(2), run = spawn) {
  const selectedOptions = options(args);
  let selection;
  if (selectedOptions.specs.length) selection = { full: false, specs: selectedOptions.specs };
  else {
    const selected = run(
      process.execPath,
      [
        'scripts/select-e2e.mjs',
        '--base',
        selectedOptions.base,
        '--json',
        ...(selectedOptions.explain ? ['--explain'] : []),
      ],
      { stdio: ['inherit', 'pipe', 'inherit'] },
    );
    if (selected.status !== 0) return selected.status ?? 1;
    selection = JSON.parse(selected.stdout);
  }
  const runs = planTargetedRuns(selection, selectedOptions.workers);
  if (selection.full) console.error('Shared hub: running the complete fixture selection; real acceptance is separate.');
  if (selectedOptions.build) {
    const prepared = run(process.execPath, ['scripts/e2e-prepare.cjs'], { stdio: 'inherit' });
    if (prepared.status !== 0) return prepared.status ?? 1;
  }
  const cli = fileURLToPath(new URL('../node_modules/playwright/cli.js', import.meta.url));
  for (const args of runs) {
    const tested = run(process.execPath, [cli, ...args], { stdio: 'inherit' });
    if (tested.status !== 0) return tested.status ?? 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runTargeted();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

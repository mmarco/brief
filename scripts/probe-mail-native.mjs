import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createRun } from '../src/validation/mail-backends/run.ts';
import { checkPrerequisites, checkPreservation, stopOwned } from './probe-sqlite-search.mjs';
const run = createRun(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
const bundle = join(homedir(), 'Library/Application Support/Brief-Dev/Brief-Dev.app');
const entry = resolve('out/mail-probe/apple-real-main.cjs'),
  manifest = join(run.root, 'manifest.json');
let before,
  child,
  exited = false,
  report;
try {
  before = checkPrerequisites(bundle, entry, JSON.parse(readFileSync('package.json', 'utf8')).devDependencies.electron);
  child = spawn(
    process.execPath,
    ['scripts/dev-launch.cjs', entry, `--manifest=${manifest}`, `--user-data-dir=${run.root}`],
    { stdio: 'ignore' },
  );
  child.on('exit', () => {
    exited = true;
  });
  const deadline = Date.now() + 180000;
  while (!existsSync(join(run.root, 'apple-real.json')) && !exited && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 100));
  report = existsSync(join(run.root, 'apple-real.json'))
    ? JSON.parse(readFileSync(join(run.root, 'apple-real.json'), 'utf8'))
    : { status: 'unavailable', reason: 'native-probe-timeout' };
  const settle = Date.now() + 10000;
  while (!exited && Date.now() < settle) await new Promise((r) => setTimeout(r, 100));
} catch {
  report = { status: 'unavailable', reason: 'native-prerequisite' };
} finally {
  if (child && !exited && existsSync(join(run.root, 'main.pid')))
    stopOwned(Number(readFileSync(join(run.root, 'main.pid'), 'utf8')));
  const preservation = before ? checkPreservation(before, bundle) : { status: 'not-run' };
  const result = { schema: 1, runId: run.id, baseline: run.baseline, report, preservation };
  writeFileSync(join(run.root, 'native-summary.json'), JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
  writeFileSync('docs/validation/nextcloud-mail-real-apple.json', JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ manifest, status: report.status, preservation: preservation.status }));
}

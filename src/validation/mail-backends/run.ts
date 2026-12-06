import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export const OWNER_LABEL = 'dev.brief.mail-validation.run';
export interface RunManifest {
  schema: 1;
  id: string;
  root: string;
  baseline: string;
  resources: { kind: 'container' | 'volume' | 'network'; name: string }[];
}

/** Only newly allocated private temporary roots are accepted, never caller-selected profiles. */
export function createRun(baseline: string): RunManifest {
  if (!/^[a-f0-9]{40}$/.test(baseline)) throw new Error('invalid-baseline');
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'brief-mail-validation-')));
  chmodSync(root, 0o700);
  const run: RunManifest = { schema: 1, id: randomUUID(), root, baseline, resources: [] };
  saveRun(run);
  return run;
}

export function resourceName(run: RunManifest, suffix: string): string {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(suffix)) throw new Error('invalid-resource-suffix');
  return `brief-mail-${run.id}-${suffix}`;
}

function validateRoot(run: RunManifest): void {
  if (run.schema !== 1 || !/^[a-f0-9-]{36}$/.test(run.id)) throw new Error('invalid-manifest');
  const root = realpathSync(run.root);
  if (
    root !== run.root ||
    lstatSync(root).isSymbolicLink() ||
    !basename(root).startsWith('brief-mail-validation-') ||
    join(realpathSync(tmpdir()), basename(root)) !== root ||
    !privateRunRoot(root)
  )
    throw new Error('unsafe-run-root');
}

function privateRunRoot(root: string): boolean {
  if (process.platform !== 'win32') return (lstatSync(root).mode & 0o777) === 0o700;
  const result = execFileSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    [
      '-NoProfile',
      '-File',
      fileURLToPath(new URL('../../../tests/fixtures/private-file-access.ps1', import.meta.url)),
      '-Path',
      root,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 },
  );
  return JSON.parse(result) === true;
}

export function saveRun(run: RunManifest): void {
  validateRoot(run);
  if (existsSync(join(run.root, 'manifest.json')) && lstatSync(join(run.root, 'manifest.json')).isSymbolicLink())
    throw new Error('symlink-manifest');
  writeFileSync(join(run.root, 'manifest.json'), JSON.stringify(run, null, 2) + '\n', { mode: 0o600 });
}

export function verifyRun(run: RunManifest): void {
  validateRoot(run);
  const saved = JSON.parse(readFileSync(join(run.root, 'manifest.json'), 'utf8')) as RunManifest;
  if (JSON.stringify(saved) !== JSON.stringify(run)) throw new Error('manifest-mismatch');
}

/** The executor must inspect actual daemon labels before removing each listed resource. */
export function assertOwnedResource(
  run: RunManifest,
  kind: RunManifest['resources'][number]['kind'],
  name: string,
  labels: Record<string, string>,
): void {
  verifyRun(run);
  if (
    !run.resources.some((r) => r.kind === kind && r.name === name) ||
    !name.startsWith(`brief-mail-${run.id}-`) ||
    labels[OWNER_LABEL] !== run.id
  )
    throw new Error('unowned-resource');
}

/** Call only after all external resources have been removed and journaled. */
export function removeRunDirectory(run: RunManifest): void {
  verifyRun(run);
  if (run.resources.length) throw new Error('resources-remain');
  rmSync(run.root, { recursive: true });
}

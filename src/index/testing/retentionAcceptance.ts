/** Safe test-process facade: source imports with SQL are loaded only by Vite. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SourceKind } from '../../source/contract';
export type OwnedRetentionLab = {
  root: string;
  profileDir: string;
  dbPath: string;
  accounts: Array<{ alias: string; source: SourceKind; accountId: string; accountKey: string }>;
  records: Array<{ alias: string; accountAlias: string; recordId: string; nativeKey: string }>;
};
export type Scenario = 'two-accounts' | 'drive-versions' | 'private-work' | 'legacy';
const MARKER = '.ws09-owned.json';

export function ownedRoot(root: string): string {
  const full = resolve(root);
  const rel = relative(realpathSync(tmpdir()), full);
  if (!rel || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !basename(full).startsWith('brief-ws09-'))
    throw new Error('ws09-owned-root-required');
  let current = full;
  while (current !== dirname(current)) {
    if (lstatSync(current).isSymbolicLink()) throw new Error('ws09-linked-root');
    if (current === realpathSync(tmpdir())) break;
    current = dirname(current);
  }
  if (resolve(realpathSync(full)) !== full) throw new Error('ws09-linked-root');
  return full;
}

export function assertOwnedRetentionLab(lab: OwnedRetentionLab): void {
  const root = ownedRoot(lab.root);
  if (lab.profileDir !== join(root, 'profile') || lab.dbPath !== join(root, 'profile', 'brief.db'))
    throw new Error('ws09-owned-path-required');
  for (const entry of [lab.profileDir, lab.dbPath])
    if (lstatSync(entry).isSymbolicLink() || resolve(realpathSync(entry)) !== entry)
      throw new Error('ws09-owned-path-required');
  const marker = JSON.parse(readFileSync(join(root, MARKER), 'utf8')) as { root: string; id: string };
  if (marker.root !== root || typeof marker.id !== 'string' || !marker.id)
    throw new Error('ws09-owned-marker-required');
}

export async function seedOwnedRetentionLab(root: string, scenario: Scenario): Promise<OwnedRetentionLab> {
  ownedRoot(root);
  if (readdirSync(root).length) throw new Error('ws09-owned-empty-root-required');
  if (process.env.VITEST === 'true')
    return (await import('./retentionAcceptanceSeed')).seedOwnedRetentionLab(root, scenario);
  // Playwright's TS loader cannot import the production SQL resources. Keep seeding
  // in a short-lived Vite process while Electron is closed, never in main/renderer.
  await promisify(execFile)(
    process.execPath,
    [
      resolve('node_modules/vite-node/vite-node.mjs'),
      resolve('e2e/helpers/seedRetentionAcceptance.ts'),
      root,
      scenario,
    ],
    { cwd: process.cwd(), timeout: 60_000, windowsHide: true },
  );
  const lab = JSON.parse(readFileSync(join(root, '.ws09-lab.json'), 'utf8')) as OwnedRetentionLab;
  assertOwnedRetentionLab(lab);
  return lab;
}

export function retentionAcceptanceEnv(lab: OwnedRetentionLab, modelUrl = 'http://127.0.0.1:1'): NodeJS.ProcessEnv {
  assertOwnedRetentionLab(lab);
  const model = new URL(modelUrl);
  if (
    model.protocol !== 'http:' ||
    // The test Ollama address accepts 127.0.0.1 only (src/main/localOllama.ts, userOllamaOrigin).
    model.hostname !== '127.0.0.1' ||
    model.username ||
    model.password
  )
    throw new Error('ws09-loopback-model-required');
  // launchServices merges this over process.env: omitted keys would be inherited again.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env))
    if (key.startsWith('BRIEF_') || key.startsWith('IMSG_') || key.endsWith('_API_KEY')) env[key] = undefined;
  return {
    ...env,
    ANTHROPIC_API_KEY: '',
    LLMAPI_API_KEY: '',
    BRIEF_OLLAMA_ORIGIN: modelUrl,
    BRIEF_SLACK_STORES_ROOT: join(lab.root, 'slack-stores'),
    BRIEF_WHATSAPP_STORES_ROOT: join(lab.root, 'whatsapp-stores'),
  };
}

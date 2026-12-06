import { afterEach, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const require = createRequire(import.meta.url);
const { requiredResources } = require('../scripts/windows/required-resources.cjs') as {
  requiredResources: (root: string) => string[];
};
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
it('fails required readiness for every absent helper and media resource even after a best-effort install', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-required-resources-'));
  roots.push(root);
  for (const name of ['gog', 'wacli', 'slacrawl', 'reader-media'])
    writeFileSync(join(root, name + '.lock.json'), JSON.stringify({ version: 'unavailable', artifacts: {} }));
  const failures = requiredResources(root);
  for (const name of ['gog', 'wacli', 'slacrawl', 'reader-media'])
    expect(failures.some((value) => value.startsWith(name + ':'))).toBe(true);
});
it.runIf(process.platform === 'win32' && process.arch === 'arm64')(
  'validates required resources against the worktree locks rather than cache existence',
  () => {
    const failures = requiredResources(resolve('.'));
    expect(failures.every((value) => /^(gog|wacli|slacrawl|reader-media):/.test(value))).toBe(true);
  },
);

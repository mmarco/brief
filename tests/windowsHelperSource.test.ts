import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { verifySourceTree, verifyPatch } = require('../scripts/windows/helper-source.cjs');
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'brief-helper-source-'));
  roots.push(root);
  mkdirSync(join(root, 'cmd'));
  const bytes = Buffer.from('package main\n');
  writeFileSync(join(root, 'cmd', 'main.go'), bytes);
  return {
    root,
    manifest: {
      files: [
        {
          path: 'cmd/main.go',
          size: bytes.length,
          sha: createHash('sha1')
            .update(Buffer.from('blob ' + bytes.length + '\0'))
            .update(bytes)
            .digest('hex'),
        },
      ],
    },
  };
}
it('accepts exact Git blobs and refuses a changed private-fork source file', () => {
  const { root, manifest } = fixture();
  expect(verifySourceTree(root, manifest)).toBe(1);
  writeFileSync(join(root, 'cmd', 'main.go'), 'changed source\n');
  expect(() => verifySourceTree(root, manifest)).toThrow('helper-source-hash');
});
it('refuses escaping source paths before reading anything outside the source', () => {
  const { root, manifest } = fixture();
  for (const path of ['../foreign.go', 'C:/foreign.go', '/foreign.go', 'cmd\\foreign.go']) {
    expect(() => verifySourceTree(root, { files: [{ ...manifest.files[0], path }] })).toThrow('helper-source-path');
  }
});
it('rejects a changed patch before starting a compiler', () => {
  const { root } = fixture();
  const patch = join(root, 'windows.patch');
  writeFileSync(patch, 'reviewed patch\n');
  const hash = createHash('sha256').update(readFileSync(patch)).digest('hex');
  expect(verifyPatch(patch, hash)).toBe(hash);
  writeFileSync(patch, 'changed patch\n');
  expect(() => verifyPatch(patch, hash)).toThrow('helper-patch-hash');
});

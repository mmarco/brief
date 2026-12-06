import { expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import manifest from './formats/manifest.json';
it('keeps every tiny generated fixture licensed, described and hash-pinned', () => {
  const root = join(import.meta.dirname, 'formats');
  expect(manifest.map((item) => item.name).sort()).toEqual(
    readdirSync(root)
      .filter((name) => name !== 'manifest.json')
      .sort(),
  );
  for (const item of manifest) {
    const bytes = readFileSync(join(root, item.name));
    expect(bytes.length, item.name).toBe(item.bytes);
    expect(createHash('sha256').update(bytes).digest('hex'), item.name).toBe(item.sha256);
    expect(item.license).toContain('CC0-1.0');
    expect(item.description.length).toBeGreaterThan(10);
  }
});
it('holds same-name pairs with unequal bytes and inert files that never execute (complete-uat-ws07 D3)', () => {
  const root = join(import.meta.dirname, 'formats');
  const digest = (name: string): string | undefined => manifest.find((item) => item.name === name)?.sha256;
  for (const [a, b] of [
    ['pair-report-a.pdf', 'pair-report-b.pdf'],
    ['pair-photo-a.png', 'pair-photo-b.png'],
  ] as const) {
    expect(digest(a), a).toBeDefined();
    expect(digest(b), b).toBeDefined();
    expect(digest(a)).not.toBe(digest(b));
  }
  for (const name of ['inert-notes.txt', 'inert-page.html', 'inert-run.command'])
    expect(digest(name), name).toBeDefined();
  for (const name of readdirSync(root)) expect(statSync(join(root, name)).mode & 0o111, name).toBe(0);
});

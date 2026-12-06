import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectControlSites, parseControlSites } from '../scripts/component-census';

describe('component census', () => {
  it('counts repeated TSX controls exactly once and retains their owner and native attributes', () => {
    const rows = parseControlSites(
      `export function Example() { return <><button type="submit">Save</button><button disabled>Cancel</button><Button asChild><a href="/">Home</a></Button><input aria-label="Name" /></>; }`,
      'Example.tsx',
    );
    expect(rows.map(({ tag, owner }) => [tag, owner])).toEqual([
      ['button', 'Example'],
      ['button', 'Example'],
      ['Button', 'Example'],
      ['input', 'Example'],
    ]);
    expect(rows[0]).toMatchObject({ path: 'Example.tsx', line: 1, text: 'Save', attributes: { type: '"submit"' } });
    expect(rows[3]?.attributes).toEqual({ 'aria-label': '"Name"' });
  });

  it('excludes test files and counts nested production TSX in a deterministic order', () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-census-test-'));
    try {
      mkdirSync(join(root, 'nested'));
      writeFileSync(join(root, 'nested', 'Z.tsx'), 'export const Z = () => <IconButton label="Close">×</IconButton>');
      writeFileSync(join(root, 'A.tsx'), 'export const A = () => <label><select /></label>');
      writeFileSync(join(root, 'A.test.tsx'), 'export const A = () => <button />');
      writeFileSync(join(root, 'A.spec.tsx'), 'export const A = () => <button />');
      writeFileSync(join(root, 'not-code.md'), '<button />');
      expect(collectControlSites(root, root).map(({ path, tag }) => [path, tag])).toEqual([
        ['A.tsx', 'label'],
        ['A.tsx', 'select'],
        ['nested/Z.tsx', 'IconButton'],
      ]);
    } finally {
      // mkdtempSync creates this exact owned root. It never contains a Brief profile.
      rmSync(root, { recursive: true, force: true });
    }
  });
});

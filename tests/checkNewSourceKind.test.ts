import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXPECTED } from '../scripts/check-new-source-kind.mjs';

describe('new source kind scratch proof', () => {
  it('keeps the exact compiler failure files in the connector guide', () => {
    const guide = readFileSync(resolve('docs/CONNECTORS.md'), 'utf8').replaceAll('\r\n', '\n');
    const section = guide.match(/### Scratch proof's expected failing files\n\n([\s\S]*?)(?=\n## )/)?.[1];
    expect(section).toBeDefined();
    const documented = [...(section ?? '').matchAll(/^- `([^`]+)`$/gm)].map((match) => match[1]);
    expect(documented.length).toBe((section ?? '').split('\n').filter((line) => line.startsWith('- ')).length);
    expect(new Set(documented).size).toBe(documented.length);
    expect(new Set(EXPECTED).size).toBe(EXPECTED.length);
    expect(documented.sort()).toEqual([...EXPECTED].sort());
  });
});

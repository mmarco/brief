/** Drive has no product or e2e fixture switch; its tests use injected fakes and fixture pages (D10). */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx|mjs|cjs|js)$/.test(name) ? [path] : [];
  });
}
const SELF = join(__dirname, 'no-fixture.test.ts');
describe('no Google Drive fixture', () => {
  it('has no production Drive fixture switch', () => {
    const scanned = ['src', 'scripts', 'e2e'].flatMap((d) => files(join(ROOT, d))).filter((f) => f !== SELF);
    expect(
      scanned
        .filter((f) => readFileSync(f, 'utf8').includes('BRIEF_GOOGLE_DRIVE_FIXTURE'))
        .map((f) => relative(ROOT, f)),
    ).toEqual([]);
  });
});

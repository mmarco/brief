/** Drive has no product or e2e fixture; only the opt-in isolated real-account spec exercises consent. */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fixtureTokens } from '../gmail/test-fixtures';
import { hasGoogleScope } from '../gmail/auth';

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
  it('never grants Drive through the Gmail fixture sign-in', () => {
    expect(hasGoogleScope(fixtureTokens(), 'gmail')).toBe(true);
    expect(hasGoogleScope(fixtureTokens(), 'drive')).toBe(false);
  });
});

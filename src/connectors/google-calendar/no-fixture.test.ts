/**
 * Google Calendar has no dev or e2e fixture (user decision, design decision 9).
 * The fake API exists for unit tests only.
 */
import { describe, expect, it } from 'vitest';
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

describe('no Google Calendar fixture', () => {
  it('imports the fake Calendar API only from unit tests and test harnesses', () => {
    const offenders = files(join(ROOT, 'src'))
      // Unit tests and test-only harnesses under a `testing/` directory may use it.
      .filter((f) => !/\.test\.tsx?$/.test(f) && !f.replaceAll('\\', '/').includes('/testing/'))
      .filter((f) => readFileSync(f, 'utf8').includes('fakeCalendarApi'));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('has no BRIEF_GOOGLE_CALENDAR_FIXTURE switch anywhere in the app, scripts or e2e', () => {
    const scanned = ['src', 'scripts', 'e2e'].flatMap((d) => files(join(ROOT, d))).filter((f) => f !== SELF);
    const offenders = scanned.filter((f) => readFileSync(f, 'utf8').includes('BRIEF_GOOGLE_CALENDAR_FIXTURE'));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('never grants Calendar through the Gmail fixture sign-in', () => {
    expect(hasGoogleScope(fixtureTokens(), 'gmail')).toBe(true);
    expect(hasGoogleScope(fixtureTokens(), 'calendar')).toBe(false);
  });
});

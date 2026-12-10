/**
 * Apple Calendar has no dev or e2e fixture (user decision; the change's design
 * D11). The fake iCloud Calendar client exists for unit tests only, and nothing in the
 * product, the scripts or the e2e suite may fake a calendar.
 */
import { describe, expect, it } from 'vitest';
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

describe('no Apple Calendar fixture', () => {
  it('imports the fake iCloud Calendar client only from unit tests and test harnesses', () => {
    const offenders = files(join(ROOT, 'src'))
      .filter((f) => !/\.test\.tsx?$/.test(f) && !f.replaceAll('\\', '/').includes('/testing/'))
      .filter((f) => readFileSync(f, 'utf8').includes('fakeIcloudCalendar'));
    expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
  });

  it('has no calendar fixture switch anywhere in the app, scripts or e2e', () => {
    const scanned = ['src', 'scripts', 'e2e'].flatMap((d) => files(join(ROOT, d))).filter((f) => f !== SELF);
    for (const flag of ['BRIEF_CALENDAR_FIXTURE', 'BRIEF_APPLE_CALENDAR_FIXTURE', 'createCalendarFixture']) {
      const offenders = scanned.filter((f) => readFileSync(f, 'utf8').includes(flag));
      expect(offenders.map((f) => relative(ROOT, f))).toEqual([]);
    }
  });
});

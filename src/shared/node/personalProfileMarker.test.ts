/** add-personal-test-profiles design D12: the profile marker that the app's guard and the launchers read. */
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PERSONAL_PROFILE_MARKER, personalProfileMarkerText, readPersonalProfileMarker } from './personalProfileMarker';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-profile-marker-')));
  made.push(dir);
  return dir;
}

describe('readPersonalProfileMarker', () => {
  it('reads the kind that the routine wrote, and null without a marker file', () => {
    const live = tempDir();
    writeFileSync(join(live, PERSONAL_PROFILE_MARKER), personalProfileMarkerText('live'));
    const run = tempDir();
    writeFileSync(join(run, PERSONAL_PROFILE_MARKER), personalProfileMarkerText('run'));
    expect(readPersonalProfileMarker(live)).toBe('live');
    expect(readPersonalProfileMarker(run)).toBe('run');
    expect(readPersonalProfileMarker(tempDir())).toBeNull();
  });

  it('reports a marker file that is a link, is not JSON, or names another owner or kind as invalid', () => {
    const cases: Array<(dir: string) => void> = [
      (dir) => writeFileSync(join(dir, PERSONAL_PROFILE_MARKER), '{ not json'),
      (dir) => writeFileSync(join(dir, PERSONAL_PROFILE_MARKER), JSON.stringify({ owner: 'other', kind: 'live' })),
      (dir) =>
        writeFileSync(
          join(dir, PERSONAL_PROFILE_MARKER),
          JSON.stringify({ owner: 'brief-personal-test-profiles', kind: 'x' }),
        ),
      (dir) => {
        const target = join(tempDir(), 'marker.json');
        writeFileSync(target, personalProfileMarkerText('run'));
        symlinkSync(target, join(dir, PERSONAL_PROFILE_MARKER));
      },
    ];
    for (const make of cases) {
      const dir = tempDir();
      make(dir);
      expect(readPersonalProfileMarker(dir)).toBe('invalid');
    }
  });
});

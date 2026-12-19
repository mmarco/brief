/**
 * The profile marker of the personal test profiles (add-personal-test-profiles design D1 and D12): the file that the
 * setup routine writes into a profile directory that it made, the live profile (`live`) or a run clone of the fixture
 * (`run`). e2e/helpers/personalProfiles.ts writes it; the launchers and the live test send guard of the app
 * (src/main/liveTestGuard.ts) read it. The guard is active on a profile with a `live` marker wherever that profile is,
 * so a copy or a rename of the live profile stays guarded.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const PERSONAL_PROFILE_MARKER = '.brief-personal-profile.json';
export const PERSONAL_PROFILE_OWNER = 'brief-personal-test-profiles';
export type PersonalProfileKind = 'live' | 'run';

/** The text of the marker of `kind`. */
export function personalProfileMarkerText(kind: PersonalProfileKind): string {
  return JSON.stringify({ owner: PERSONAL_PROFILE_OWNER, kind });
}

/**
 * The kind that the marker of `profileDir` names; null when the directory has no marker file; `invalid` for a marker
 * file that is a link, is not a regular file, cannot be read or names another owner or kind.
 */
export function readPersonalProfileMarker(profileDir: string): PersonalProfileKind | 'invalid' | null {
  const marker = join(profileDir, PERSONAL_PROFILE_MARKER);
  try {
    const facts = lstatSync(marker, { throwIfNoEntry: false });
    if (!facts) return null;
    if (!facts.isFile()) return 'invalid';
    const value = JSON.parse(readFileSync(marker, 'utf8')) as { owner?: unknown; kind?: unknown };
    return value?.owner === PERSONAL_PROFILE_OWNER && (value.kind === 'live' || value.kind === 'run')
      ? value.kind
      : 'invalid';
  } catch {
    return 'invalid';
  }
}
